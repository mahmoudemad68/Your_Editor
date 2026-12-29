"""Fail artifact publication if retained evidence still contains credentials.

Inspect structured trace fields independently of sanitization, including decoded
bodies, nested serialized JSON and archive names. Print counts and locations only,
never values.

Each location names a published file by its SHA-256, the SHA-256 of its path (or
archive entry name) and a byte offset in that file. The offset of a match in decoded
JSON or in a compressed PNG chunk is that of the enclosing JSON text or chunk, also
for an archive inside that decoded content. It is null for a match in the name itself.

Known limit: the ASCII projection joins bytes that were not adjacent, so compressed
media can form "scheme://user@" by chance (about 5% per MB of random data). Only the
image data of a fully valid PNG that is not interlaced, or of a fully valid baseline
JPEG with one scan, is exempt. Progressive JPEG, MP4, WebM and fonts keep that risk,
and the decoded scan of any binary keeps a smaller one (about 0.2% per MB). Do not
remove it by skipping extensions, dropping the pattern for binaries or matching
adjacent bytes only: each would hide credentials that the audit finds today.
"""

import argparse
import base64
import hashlib
import io
import json
import re
import struct
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple
from urllib.parse import unquote_plus

# Independent detector: never import sanitizer classifiers or patterns.
MAX_ARCHIVE_DEPTH = 3
MAX_EXPANDED_BYTES = 64 * 1024 * 1024
MAX_JSON_DEPTH = 32
MAX_LOCATIONS = 20
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_COMPRESSED_CHUNKS = {b"zTXt", b"iTXt", b"iCCP"}
# A compressed chunk may expand to 100 times its size, or 64 KiB if that is larger,
# but never beyond 4 MiB or what is left of MAX_EXPANDED_BYTES.
MAX_PNG_CHUNK_BYTES = 4 * 1024 * 1024
MAX_PNG_CHUNK_RATIO = 100
MIN_PNG_CHUNK_ALLOWANCE = 64 * 1024
MAX_PNG_DIMENSION = 2**31 - 1
# Samples per pixel and legal bit depths of each PNG color type.
PNG_COLOR_TYPES = {
    0: (1, (1, 2, 4, 8, 16)),
    2: (3, (8, 16)),
    3: (1, (1, 2, 4, 8)),
    4: (2, (8, 16)),
    6: (4, (8, 16)),
}
MAX_PNG_ROW_FILTER = 4
# Pixels are inflated only to validate them, across all PNGs of one audit. Past this
# limit an image is no longer exempt from any check.
MAX_PNG_PIXEL_BYTES = 512 * 1024 * 1024
JPEG_START = b"\xff\xd8"
# In a scan 0xFF comes before a zero, which marks it as data, or a restart marker.
JPEG_SCAN_END = re.compile(rb"\xff[^\x00\xd0-\xd7]")
JPEG_RESTART = re.compile(rb"\xff([\xd0-\xd7])")
# Markers of segments that hold no picture structure: APP0 to APP15, and comments.
JPEG_METADATA = {*range(0xE0, 0xF0), 0xFE}
MAX_JPEG_MCU_BLOCKS = 10
# Scans are decoded only to validate them, across all JPEGs of one audit. Past this
# limit an image is no longer exempt from any check.
MAX_JPEG_SCAN_BYTES = 16 * 1024 * 1024
DEFAULT_SECRETS = [
    "editagent-dev-secret",
    "editagent-dev-password",
    "local-development-jwt-secret-32chars",
]
JWT = re.compile(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
ESCAPE = re.compile(
    r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\x9b[0-?]*[ -/]*[@-~]"
)
RAW_ESCAPE = re.compile(
    rb"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]"
)
# The characters that normalized() and the ASCII projection keep.
KEPT_TEXT = re.compile("[\t\n\r -~\xa0-\U0010ffff]+")
KEPT_BYTES = re.compile(rb"[\t\n\r -~]+")
DROPPED_BYTES = KEPT_BYTES.sub(b"", bytes(range(256)))
ARTIFACT_EXTENSIONS = {
    ".css",
    ".html",
    ".jpeg",
    ".jpg",
    ".js",
    ".json",
    ".jsonl",
    ".log",
    ".mp4",
    ".network",
    ".png",
    ".trace",
    ".txt",
    ".webm",
    ".zip",
}


class AuditFailure(ValueError):
    """An audit failure whose message is safe to publish."""


def artifact_class(name):
    suffix = Path(name).suffix.lower()
    return suffix if suffix in ARTIFACT_EXTENSIONS else "other"


def variants(secrets):
    from urllib.parse import quote, quote_plus

    values = set()
    for secret in secrets:
        if not isinstance(secret, str):
            raise TypeError("Audit secrets must be strings")
        if secret:
            values.update((secret, quote(secret, safe=""), quote_plus(secret, safe="")))
            for encoder in (base64.b64encode, base64.urlsafe_b64encode):
                encoded = encoder(secret.encode()).decode()
                values.update((encoded, encoded.rstrip("=")))
    return values


def normalized(value):
    # Audit stripping is separate from the sanitizer's decoder. Raw-byte
    # projection below remains a second check even when JSON parsing succeeds.
    return "".join(
        c
        for c in ESCAPE.sub("", value)
        if c in "\t\n\r" or ord(c) >= 32 and not 127 <= ord(c) <= 159
    )


KEY = re.compile(
    r"authorization|cookie|password|passwd|secret|token|credential|csrf|signature|x[-_]amz[-_]|api[-_]?key|awsaccesskeyid",
    re.IGNORECASE,
)
ASSIGNMENT = re.compile(
    r"(?i)([\"']?[\w-]*(?:password|passwd|secret|token|credential|csrf|signature|x-amz-[\w-]*|api[_-]?key|awsaccesskeyid)[\w-]*[\"']?\s*[=:]\s*)(\"[^\"\r\n]*\"|'[^'\r\n]*'|[^\s&;,<>}]+)"
)
BEARER = re.compile(r"\bBearer\s+(\S+)", re.IGNORECASE)
URI_USER = re.compile(r"[a-z][a-z0-9+.-]*://([^/@\s]+)@", re.IGNORECASE)


class Scan(NamedTuple):
    """Where scanned text came from. `locate` maps a position in it to a location."""

    path: str
    kind: str
    locate: Callable[[int], dict]
    userinfo: bool = True

    def starting_at(self, start):
        return self._replace(locate=lambda position: self.locate(start + position))

    def structured_at(self, start):
        return self._replace(
            path="structured_" + self.path, locate=lambda _: self.locate(start)
        )


def location(raw, name, offset):
    return {
        "fileSha256": hashlib.sha256(raw).hexdigest(),
        "entryNameSha256": hashlib.sha256(
            name.encode("utf-8", "surrogatepass")
        ).hexdigest(),
        "offset": offset,
    }


def index_before_stripping(value, position, escape, kept):
    """Map a position in stripped text back to an index in the original value."""
    start = 0
    for boundary in (*escape.finditer(value), None):
        end = boundary.start() if boundary else len(value)
        for run in kept.finditer(value, start, end):
            if position < len(run[0]):
                return run.start() + position
            position -= len(run[0])
        start = boundary.end() if boundary else end
    return start


def byte_offset(raw, encoding, index):
    """Find the byte where the character at `index` of the decoded text starts."""
    low = 2 if encoding == "utf-16" else 3 if raw.startswith(b"\xef\xbb\xbf") else 0
    high = len(raw)
    while low < high:
        middle = (low + high) // 2
        if len(raw[:middle].decode(encoding, errors="replace")) > index:
            high = middle
        else:
            low = middle + 1
    return max(low - 1, 0)


def png_chunks(raw):
    """Return the (type, start, end) payload spans up to IEND, and their validity.

    A damaged PNG still yields the chunks that can be read, so its compressed text is
    inspected, but it is never reported as valid.
    """
    chunks = []
    if not raw.startswith(PNG_SIGNATURE):
        return chunks, False
    valid = True
    offset = len(PNG_SIGNATURE)
    while offset + 8 <= len(raw):
        length, chunk_type = struct.unpack_from(">I4s", raw, offset)
        if not chunk_type.isalpha():
            return chunks, False
        start = offset + 8
        end = start + length
        chunks.append((chunk_type, start, min(end, len(raw))))
        if end + 4 > len(raw):
            return chunks, False
        (checksum,) = struct.unpack_from(">I", raw, end)
        valid = valid and zlib.crc32(raw[offset + 4 : end]) == checksum
        if chunk_type == b"IEND":
            header_type, header_start, header_end = chunks[0]
            header = header_type == b"IHDR" and header_end - header_start == 13
            return chunks, valid and header and length == 0
        offset = end + 4
    return chunks, False


def png_image_layout(header):
    """Return the bytes per row and the rows of the pixels that an IHDR declares.

    None means that the header is illegal, or that the image is interlaced. Browsers
    and FFmpeg do not write interlaced screenshots, so those simply keep every check.
    """
    width, height, depth, color, compression, filtering, interlace = struct.unpack(
        ">IIBBBBB", header
    )
    samples, depths = PNG_COLOR_TYPES.get(color, (0, ()))
    if (
        not 0 < width <= MAX_PNG_DIMENSION
        or not 0 < height <= MAX_PNG_DIMENSION
        or depth not in depths
        or compression
        or filtering
        or interlace
    ):
        return None
    # Each row starts with its filter type.
    return 1 + (width * samples * depth + 7) // 8, height


def is_complete_image(raw, header, spans, budget):
    """Check that the IDAT payloads are one whole zlib stream of the declared pixels."""
    layout = png_image_layout(header)
    if layout is None:
        return False
    row_bytes, rows = layout
    expected = row_bytes * rows
    if expected > budget[0]:
        return False
    stream = zlib.decompressobj()
    step = 1024 * 1024
    inflated = 0

    def accept(pixels):
        nonlocal inflated
        filters = pixels[-inflated % row_bytes :: row_bytes]
        inflated += len(pixels)
        budget[0] -= len(pixels)
        return inflated <= expected and max(filters, default=0) <= MAX_PNG_ROW_FILTER

    try:
        for start, end in spans:
            pending = raw[start:end]
            while pending:
                if stream.eof or not accept(stream.decompress(pending, step)):
                    return False
                pending = stream.unconsumed_tail or stream.unused_data
        while not stream.eof:
            rest = stream.decompress(b"", step)
            if not rest or not accept(rest):
                return False
    except zlib.error:
        return False
    return inflated == expected


def jpeg_huffman_table(is_ac, counts, symbols):
    """Map the next 16 bits to (coefficients << 8) + bits, or 0 for an unused code.

    The bits include those of the value after the code. End of block has no
    coefficients. None means that the table is illegal in a baseline JPEG.
    """
    table = []
    symbols = iter(symbols)
    for length, count in enumerate(counts, 1):
        if len(table) + (count << 16 - length) > 1 << 16:
            return None
        for symbol in (next(symbols) for _ in range(count)):
            run, size = symbol >> 4, symbol & 15
            if not is_ac:
                if symbol > 11:
                    return None
                run = 0
            elif size > 10 or size == 0 and run not in (0, 15):
                return None
            else:
                run = run + 1 if symbol else 0
            table += [(run << 8) + length + size] * (1 << 16 - length)
    return table + [0] * ((1 << 16) - len(table))


def jpeg_structure(raw):
    """Return the scan of a baseline JPEG and what is needed to decode it.

    That is (start, end, blocks of one MCU, MCUs, restart interval), where a block is
    the pair of its Huffman tables. None means that the JPEG is malformed,
    or that it is of a kind that browsers and FFmpeg do not write for screenshots
    (progressive, several scans, 12 bits), which simply keeps every check.
    """
    if not raw.startswith(JPEG_START):
        return None
    huffman, quantization = {}, set()
    frame = None
    interval = 0
    offset = len(JPEG_START)
    while offset + 4 <= len(raw):
        prefix, marker, length = struct.unpack_from(">BBH", raw, offset)
        payload = raw[offset + 4 : offset + 2 + length]
        if prefix != 0xFF or len(payload) != length - 2:
            return None
        offset += 2 + length
        if marker == 0xDB:
            for start in range(0, len(payload), 65):
                values = payload[start + 1 : start + 65]
                if payload[start] > 3 or len(values) != 64 or 0 in values:
                    return None
                quantization.add(payload[start])
        elif marker == 0xC4:
            while payload:
                counts = payload[1:17]
                end = 17 + sum(counts)
                # One scan needs each table once, so a second definition is not useful.
                if (
                    payload[0] not in {0x00, 0x01, 0x10, 0x11} - huffman.keys()
                    or len(payload) < end
                ):
                    return None
                table = jpeg_huffman_table(payload[0] >> 4, counts, payload[17:end])
                if table is None:
                    return None
                huffman[payload[0]] = table
                payload = payload[end:]
        elif marker == 0xDD:
            if len(payload) != 2:
                return None
            interval = int.from_bytes(payload, "big")
        elif marker == 0xC0:
            if frame or len(payload) < 6 or len(payload) != 6 + 3 * payload[5]:
                return None
            frame = payload
        elif marker == 0xDA:
            break
        elif marker not in JPEG_METADATA:
            return None
    else:
        return None
    if not frame:
        return None
    precision, height, width, count = struct.unpack_from(">BHHB", frame)
    components = [frame[start : start + 3] for start in range(6, len(frame), 3)]
    if (
        precision != 8
        or not height
        or not width
        or count not in (1, 3)
        or len({component[0] for component in components}) != count
        or len(payload) != 4 + 2 * count
        or payload[0] != count
        or payload[-3:] != b"\0\x3f\0"
    ):
        return None
    blocks = []
    across = down = 1
    for index, (identifier, sampling, table) in enumerate(components):
        horizontal, vertical = sampling >> 4, sampling & 15
        selected, tables = payload[1 + 2 * index : 3 + 2 * index]
        dc, ac = huffman.get(tables >> 4), huffman.get(0x10 | tables & 15)
        if (
            horizontal not in range(1, 5)
            or vertical not in range(1, 5)
            or table not in quantization
            or selected != identifier
            or not dc
            or not ac
        ):
            return None
        # A scan of one component has one block per MCU, whatever its sampling.
        if count > 1:
            across, down = max(across, horizontal), max(down, vertical)
        blocks += [(dc, ac)] * (horizontal * vertical if count > 1 else 1)
    end = JPEG_SCAN_END.search(raw, offset)
    if len(blocks) > MAX_JPEG_MCU_BLOCKS or not end or end[0] != b"\xff\xd9":
        return None
    units = -(-width // (8 * across)) * -(-height // (8 * down))
    return offset, end.start(), blocks, units, interval


def is_complete_scan(data, blocks, units):
    """Check that the data is exactly the coefficients of this many MCUs."""
    data = data.replace(b"\xff\0", b"\xff")
    size = 8 * len(data)
    # The last byte is padded with ones. Reading past it also reads ones.
    bits = data + b"\xff\xff\xff"
    position = 0

    def entry(table):
        byte = position >> 3
        window = int.from_bytes(bits[byte : byte + 3], "big")
        return table[window >> 8 - (position & 7) & 0xFFFF]

    for _ in range(units):
        for level, coefficients in blocks:
            code = entry(level)
            if not code:
                return False
            position += code & 0xFF
            index = 1
            while index < 64:
                code = entry(coefficients)
                if not code:
                    return False
                position += code & 0xFF
                index += code >> 8
                if not code >> 8:
                    break
            if index > 64 or position > size:
                return False
    padding = size - position
    return padding < 8 and (not padding or data[-1] | -1 << padding == -1)


def jpeg_image_data(raw, budget):
    """Return the span of the entropy-coded image data, or nothing if not all is valid."""
    structure = jpeg_structure(raw)
    if not structure:
        return []
    start, end, blocks, units, interval = structure
    if end - start > budget[0]:
        return []
    budget[0] -= end - start
    # Data and the digits of the restart markers between them, in turn.
    first, *rest = JPEG_RESTART.split(raw[start:end])
    parts = [first, *rest[1::2]]
    interval = interval or units
    if len(parts) != -(-units // interval) or any(
        marker[0] != 0xD0 + index % 8 for index, marker in enumerate(rest[::2])
    ):
        return []
    for index, part in enumerate(parts):
        if not is_complete_scan(part, blocks, min(interval, units - index * interval)):
            return []
    return [(start, end)]


def without_image_data(raw, spans):
    """Blank the image data without moving any other byte.

    ESC and a newline stop terminal escapes, lines and matches from spanning the gap.
    The projection drops the rest.
    """
    blanked = bytearray(raw)
    for start, end in spans:
        if end - start >= 2:
            blanked[start:end] = b"\x1b\n" + bytes(end - start - 2)
    return bytes(blanked)


def png_compressed_data(chunk_type, payload):
    """Return the zlib stream of a chunk, or None for an uncompressed iTXt."""
    _, separator, rest = payload.partition(b"\0")
    if not separator:
        raise ValueError("Missing PNG keyword separator")
    if chunk_type != b"iTXt":
        if rest[:1] != b"\0":
            raise ValueError("Unknown PNG compression method")
        return rest[1:]
    if rest[:1] == b"\0":
        return None
    fields = rest[2:].split(b"\0", 2)
    if rest[:2] != b"\1\0" or len(fields) != 3:
        raise ValueError("Malformed PNG international text")
    return fields[2]


def audit(directory: Path, secret_file: Path | None = None) -> dict:
    known = variants(
        DEFAULT_SECRETS
        + (
            json.loads(secret_file.read_text())
            if secret_file and secret_file.exists()
            else []
        )
    )
    counts = {
        key: 0
        for key in (
            "secret",
            "x_amz_signature",
            "bearer",
            "password",
            "token",
            "db_credentials",
        )
    }
    findings = Counter()
    locations = []
    entries = 0
    service_logs_found = 0
    service_logs_audited = 0
    raw_known = {
        secret.encode(encoding)
        for secret in known
        for encoding in ("utf-8", "utf-16-le", "utf-16-be")
    }
    budget = [MAX_EXPANDED_BYTES]
    pixel_budget = [MAX_PNG_PIXEL_BYTES]
    jpeg_budget = [MAX_JPEG_SCAN_BYTES]

    def safe(value):
        return value is None or value == "" or value == "[REDACTED]"

    def finding(key, detector, scan, position=0):
        findings[detector, scan.path, scan.kind] += 1
        if len(locations) < MAX_LOCATIONS:
            locations.append(
                {
                    "detector": detector,
                    "scanPath": scan.path,
                    "artifactClass": scan.kind,
                    **scan.locate(position),
                }
            )
        counts["secret"] += 1
        if "signature" in key.lower():
            counts["x_amz_signature"] += 1
        elif "password" in key.lower() or "passwd" in key.lower():
            counts["password"] += 1
        elif "token" in key.lower() or "cookie" in key.lower() or "csrf" in key.lower():
            counts["token"] += 1

    def text(original, scan):
        value = normalized(original)
        decoded = unquote_plus(value)

        def position(index, searched=value):
            # Fall back to the start of the text if stripping or decoding moved it.
            return index if searched == original else 0

        if any(secret in value or secret in decoded for secret in known):
            indexes = [value.find(secret) for secret in known if secret in value]
            finding("known", "known_secret", scan, position(min(indexes, default=0)))
        if match := JWT.search(value):
            finding("token", "jwt", scan, position(match.start()))
        for match in BEARER.finditer(value):
            if not safe(match[1].strip("\"'.,}")):
                counts["bearer"] += 1
                finding("token", "bearer", scan, position(match.start()))
        for match in URI_USER.finditer(value) if scan.userinfo else ():
            if not safe(unquote_plus(match[1])):
                counts["db_credentials"] += 1
                finding("userinfo", "url_userinfo", scan, position(match.start(1)))
        for match in ASSIGNMENT.finditer(decoded):
            candidate = match[2].strip("\"'")
            # Closing JSON/array/escaped-quote punctuation is not credential
            # material. Never accept arbitrary text after the redaction marker.
            if not safe(candidate) and not re.fullmatch(
                r"\[REDACTED\][\]\)}\\]*", candidate
            ):
                finding(match[1], "assignment", scan, position(match.start(), decoded))

    def structured(value, depth, scan):
        if depth > MAX_JSON_DEPTH:
            raise AuditFailure("Artifact audit nesting exceeds safe limit")
        if isinstance(value, dict):
            for key_field in ("name", "key"):
                if isinstance(value.get(key_field), str) and KEY.search(
                    normalized(value[key_field])
                ):
                    for value_field in ("value", "val"):
                        if value_field in value and not safe(value[value_field]):
                            finding(value[key_field], "structured_field", scan)
            for key, child in value.items():
                if KEY.search(normalized(key)) and not safe(child):
                    finding(key, "structured_field", scan)
                elif key == "body" and isinstance(child, str):
                    try:
                        raw = base64.b64decode(child, validate=True)
                    except ValueError:
                        pass
                    else:
                        content(
                            raw,
                            depth=depth + 1,
                            kind=scan.kind,
                            origin="base64_",
                            enclosing=scan.locate,
                        )
                else:
                    structured(child, depth + 1, scan)
        elif isinstance(value, list):
            for child in value:
                structured(child, depth + 1, scan)
        elif isinstance(value, str):
            try:
                embedded = json.loads(value)
            except ValueError:
                text(value, scan)
            else:
                if isinstance(embedded, (dict, list, str)) and embedded != value:
                    structured(embedded, depth + 1, scan)
                else:
                    text(value, scan)

    def compressed_chunk(chunk_type, payload, depth, scan):
        # Failing to read a compressed chunk is itself a finding: skipping it would
        # publish text that nothing has inspected.
        try:
            data = png_compressed_data(chunk_type, payload)
            if data is None:
                return
            allowance = max(MIN_PNG_CHUNK_ALLOWANCE, MAX_PNG_CHUNK_RATIO * len(data))
            limit = max(0, min(allowance, MAX_PNG_CHUNK_BYTES, budget[0]))
            stream = zlib.decompressobj()
            expanded = stream.decompress(data, limit + 1)
        except (ValueError, zlib.error):
            finding("png", "png_chunk_unreadable", scan)
            return
        budget[0] -= len(expanded)
        if len(expanded) > limit or depth >= MAX_JSON_DEPTH:
            finding("png", "png_chunk_limit", scan)
        elif not stream.eof or stream.unused_data:
            finding("png", "png_chunk_unreadable", scan)
        else:
            content(
                expanded,
                depth=depth + 1,
                kind=scan.kind,
                origin="png_compressed_",
                enclosing=scan.locate,
            )

    def content(
        raw,
        archive_depth=0,
        depth=0,
        name="",
        kind="other",
        origin="",
        enclosing=None,
    ):
        nonlocal entries
        entries += 1

        def locate(offset):
            # Decoded fragments are reported as their published file. A digest of the
            # fragment could be a digest of the credential alone.
            return enclosing(0) if enclosing else location(raw, name, offset)

        # No binary/text classifier may suppress a raw known-secret check.
        if any(secret in raw for secret in raw_known):
            offset = min(raw.find(secret) for secret in raw_known if secret in raw)
            finding(
                "known_raw",
                "known_secret",
                Scan(origin + "raw_bytes", kind, locate),
                offset,
            )
        # Before the archive branch, which returns: a file can be both PNG and ZIP.
        chunks, valid_png = png_chunks(raw)
        for chunk_type, start, end in chunks:
            if chunk_type in PNG_COMPRESSED_CHUNKS:
                chunk_scan = Scan(origin + "png_chunk", kind, locate)
                compressed_chunk(
                    chunk_type,
                    raw[start:end],
                    depth,
                    chunk_scan.starting_at(start - 8),
                )
        archive_claim = Path(name).suffix.lower() == ".zip" or raw.startswith(b"PK")
        if archive_claim or zipfile.is_zipfile(io.BytesIO(raw)):
            if archive_depth >= MAX_ARCHIVE_DEPTH:
                raise AuditFailure("Artifact audit archive nesting exceeds safe limit")
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                for entry in z.infolist():
                    budget[0] -= entry.file_size
                    if budget[0] < 0:
                        raise AuditFailure(
                            "Artifact audit expanded-byte budget exceeded"
                        )
                    entry_kind = artifact_class(entry.filename)
                    member = z.read(entry)
                    audit_name(entry.filename, member, entry_kind, origin, enclosing)
                    content(
                        member,
                        archive_depth + 1,
                        depth,
                        entry.filename,
                        entry_kind,
                        origin,
                        enclosing,
                    )
            return

        # Scan a control-free ASCII projection regardless of encoding, magic,
        # extension or successful decoding. This catches skipped canary logs and
        # known credentials embedded in otherwise opaque binary evidence.
        def projection(source):
            kept = RAW_ESCAPE.sub(b"", source).translate(None, DROPPED_BYTES)
            return kept.decode("ascii")

        def inspect_projection(source, path, userinfo=True):
            scan = Scan(
                origin + path,
                kind,
                lambda position: locate(
                    index_before_stripping(source, position, RAW_ESCAPE, KEPT_BYTES)
                ),
                userinfo,
            )
            inspect_text(projection(source), depth, scan)

        image = None
        image_data = [(start, end) for kind_, start, end in chunks if kind_ == b"IDAT"]
        if valid_png and is_complete_image(
            raw, raw[slice(*chunks[0][1:])], image_data, pixel_budget
        ):
            image = "png"
        elif raw.startswith(JPEG_START) and URI_USER.search(projection(raw)):
            # Decoding a scan is slow, so only a match that it could explain is worth it.
            image_data = jpeg_image_data(raw, jpeg_budget)
            image = "jpeg" if image_data else None
        if image:
            # Dropping bytes from image data makes "scheme://user@" by chance. Skip
            # only that detector, on only the image data, in only this projection.
            # The decoded scan below still finds a contiguous URL in image data.
            inspect_projection(raw, "ascii_projection", userinfo=False)
            inspect_projection(
                without_image_data(raw, image_data), image + "_metadata_projection"
            )
        else:
            inspect_projection(raw, "ascii_projection")
        encoding = (
            "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        )
        decoded = raw.decode(encoding, errors="replace")
        scan = Scan(
            origin + "unicode_normalized",
            kind,
            lambda position: locate(
                byte_offset(
                    raw,
                    encoding,
                    index_before_stripping(decoded, position, ESCAPE, KEPT_TEXT),
                )
            ),
        )
        inspect_text(normalized(decoded), depth, scan)

    def audit_name(name, raw, kind, origin="", enclosing=None):
        def locate(_):
            return enclosing(0) if enclosing else location(raw, name, None)

        text(name, Scan(origin + "artifact_name", kind, locate))

    def inspect_text(decoded, depth, scan):
        try:
            parsed = json.loads(decoded)
        except ValueError:
            start = 0
            for line, whole_line in zip(
                decoded.splitlines(), decoded.splitlines(keepends=True)
            ):
                line_scan = scan.starting_at(start)
                start += len(whole_line)
                offset = line.find("{")
                try:
                    parsed = json.loads(line[offset:]) if offset >= 0 else None
                except ValueError:
                    parsed = None
                if parsed is None:
                    text(line, line_scan)
                else:
                    text(line[:offset], line_scan)
                    structured(parsed, depth, line_scan.structured_at(offset))
        else:
            structured(parsed, depth, scan.structured_at(0))

    for file in directory.rglob("*"):
        if file.is_file():
            kind = artifact_class(file.name)
            name = str(file.relative_to(directory))
            raw = file.read_bytes()
            audit_name(name, raw, kind)
            if file.name == "services.log":
                service_logs_found += 1
            content(raw, name=name, kind=kind)
            if file.name == "services.log":
                service_logs_audited += 1
    result = {
        "entriesAudited": entries,
        "servicesLogFilesFound": service_logs_found,
        "servicesLogFilesAudited": service_logs_audited,
        **counts,
        "findings": [
            {
                "detector": detector,
                "scanPath": scan_path,
                "artifactClass": kind,
                "count": count,
            }
            for (detector, scan_path, kind), count in sorted(findings.items())
        ],
        "locations": locations,
        "locationsOmitted": findings.total() - len(locations),
    }
    if counts["secret"]:
        raise AuditFailure("Artifact credential audit failed: " + json.dumps(result))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--secret-file", type=Path)
    args = parser.parse_args()
    try:
        result = audit(args.directory, args.secret_file)
    except AuditFailure as error:
        raise SystemExit(str(error)) from None
    except Exception:  # noqa: BLE001 -- any exception detail can contain credential material
        # Exceptions from ZIP and filesystem reads can include untrusted names.
        raise SystemExit("Artifact credential audit could not complete") from None
    print("ACTUAL_ARTIFACT_SECRET_AUDIT", json.dumps(result))
