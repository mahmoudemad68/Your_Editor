"""Actual offline code switching and full-output reproducibility, not fabricated gold.

Composite fixtures are sample-exact adaptations of the licensed excerpts in
tests/fixtures/asr/manifest.json. Standalone/component equivalence measures lost
recognized content; it is not an independent human accuracy measurement.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import subprocess
import sys
import wave
from pathlib import Path
from typing import Any, Literal

import pytest

from editagent_ai_worker.domain.analysis.disfluency import (
    DETECTOR_VERSION,
    detect_disfluencies,
)
from editagent_ai_worker.domain.analysis.language_evidence import LanguageSegment
from editagent_ai_worker.domain.analysis.transcription import (
    TranscriptionAlignmentError,
    TranscriptionError,
    Word,
)
from editagent_ai_worker.domain.analysis.voice_activity import AudioIdentity
from editagent_ai_worker.infrastructure.asr_config import AsrSettings
from editagent_ai_worker.infrastructure.disfluency_lexicons import load_lexicons
from editagent_ai_worker.infrastructure.faster_whisper import FasterWhisperAdapter

ROOT = Path(__file__).resolve().parents[3]


def test_real_tiny_arabic_alignment_is_valid_or_safely_unsupported(tmp_path: Path) -> None:
    from editagent_ai_worker.infrastructure.analysis_failures import classify_failure

    path = tmp_path / "arabic.wav"
    source = fixture(path, pcm("ar.wav"))
    adapter = FasterWhisperAdapter(AsrSettings(model="tiny", model_root=ROOT / ".local/asr-models"))
    try:
        try:
            result = adapter.transcribe(str(path), source)
        except TranscriptionAlignmentError as error:
            failure = classify_failure(error)
            assert failure.category == "untrustworthy_alignment"
            assert failure.code == "unsupported" and not failure.retryable
        else:
            assert result.words
            assert all(
                0 <= word.start_us < word.end_us <= source.source_duration_us
                for word in result.words
            )
    finally:
        adapter.close()


def pcm(name: str) -> bytes:
    with wave.open(str(ROOT / "tests/fixtures/asr" / name), "rb") as stream:
        assert stream.getparams()[:3] == (1, 2, 16000)
        return stream.readframes(stream.getnframes())


def fixture(path: Path, samples: bytes) -> AudioIdentity:
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        stream.writeframes(samples)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    duration = len(samples) * 1_000_000 // 32000
    return AudioIdentity("composite", digest, "composite-asr", digest, duration, 0, duration)


def canonical(adapter: FasterWhisperAdapter, path: Path, source: AudioIdentity) -> dict[str, Any]:
    result = adapter.transcribe(str(path), source)
    return {
        "transcript": dataclasses.asdict(result),
        "provenance": adapter.provenance(source),
        "inferenceParameters": adapter.parameters(),
    }


def report(name: str, value: Any) -> None:
    directory = ROOT / ".local/asr-batch"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "fixture-attribution.json").write_text(
        (ROOT / "tests/fixtures/asr/manifest.json").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (directory / ("repair-" + name + ".json")).write_text(
        json.dumps(value, ensure_ascii=False, sort_keys=True), encoding="utf-8"
    )


@pytest.mark.parametrize("model", ["tiny", "small"])
def test_real_language_metadata_published_base_words_and_timestamps_unchanged(
    tmp_path: Path, model: Literal["tiny", "small"]
) -> None:
    """Execute pinned published code and head sequentially; no copied word gold."""
    import types

    base = "69617c539681328466af4dc311ae45fdcb978225"
    source_code = subprocess.check_output(
        [
            "git",
            "show",
            f"{base}:workers/ai-worker/src/editagent_ai_worker/infrastructure/faster_whisper.py",
        ],
        cwd=ROOT,
        timeout=20,
    )
    assert (
        hashlib.sha256(source_code).hexdigest()
        == "32f09e60741e2f6078fbf848a6666d8cdbe076b3d16a6a52b0db73b4bfe1f33c"
    )
    baseline = types.ModuleType("published_language_metadata_baseline")
    baseline.__file__ = "published-baseline/faster_whisper.py"
    exec(compile(source_code, baseline.__file__, "exec"), baseline.__dict__)
    en, ar = pcm("en.wav"), pcm("ar.wav")
    samples = {
        "english": en,
        "arabic": ar,
        "mixed-en-ar": en + ar,
        "ar-to-en": ar + en,
        "codeswitch-boundary": pcm("en-chunks.wav")[: 20 * 32000] + ar + en,
        "multiple-switches": en + ar + en + ar,
        "short": en[:6400],
        "silence": bytes(64000),
    }
    fixtures = {name: (tmp_path / f"{name}.wav", value) for name, value in samples.items()}
    identities = {name: fixture(path, value) for name, (path, value) in fixtures.items()}
    original = {}
    for label, adapter_type in [
        ("base", baseline.FasterWhisperAdapter),
        ("head", FasterWhisperAdapter),
    ]:
        adapter = adapter_type(AsrSettings(model=model, model_root=ROOT / ".local/asr-models"))
        try:
            for name, (path, _) in fixtures.items():
                try:
                    value = canonical(adapter, path, identities[name])
                except TranscriptionAlignmentError:
                    # Tiny Arabic and this 0.2-second excerpt can be rejected
                    # by the published baseline. Compare fail-closed outcomes;
                    # never manufacture accepted words or count them as success.
                    assert model == "tiny" and name in {
                        "arabic",
                        "mixed-en-ar",
                        "ar-to-en",
                        "codeswitch-boundary",
                        "multiple-switches",
                        "short",
                    }, (label, name)
                    value = {"unsupportedAlignment": True}
                legacy = json.loads(json.dumps(value))
                evidence = legacy.get("transcript", {}).pop("language_segments", [])
                if label == "base":
                    original[name] = legacy
                else:
                    assert legacy == original[name], (model, name)
                    if "unsupportedAlignment" in legacy:
                        continue
                    assert evidence
                    assert all(
                        0 <= s["start_us"] < s["end_us"] <= identities[name].duration_us
                        for s in evidence
                    )
                    assert all(
                        s["confidence"] is None for s in evidence if s["status"] != "dominant"
                    )
                    if name in {"silence", "short"}:
                        assert all(s["status"] == "unknown" for s in evidence)
                    if name in {
                        "mixed-en-ar",
                        "ar-to-en",
                        "codeswitch-boundary",
                        "multiple-switches",
                    }:
                        assert {v for s in evidence for v in s["languages"]} >= {"en", "ar"}
        finally:
            adapter.close()
    print(
        json.dumps(
            {
                "ASR_LANGUAGE_METADATA_AB": "PASS",
                "model": model,
                "base": base,
                "cases": len(fixtures),
                "completedCases": sum(
                    "unsupportedAlignment" not in value for value in original.values()
                ),
                "unchangedUnsupportedAlignmentCases": sum(
                    "unsupportedAlignment" in value for value in original.values()
                ),
                "legacyWordsTimesConfidenceProvenanceParametersExactlyEqual": True,
                "annotationAccuracy": "NOT_MEASURED_NO_QUALIFIED_REFERENCE",
            }
        )
    )


@pytest.mark.parametrize("threads", [1, 2])
def test_real_pinned_fallback_repairs_captured_native_collapse_without_decoding_text(
    threads: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    import numpy as np
    from faster_whisper import WhisperModel  # type: ignore[import-untyped]

    captured = json.loads((ROOT / "tests/fixtures/asr/tiny-collapsed-alignment.json").read_text())
    assert captured["createdBy"] == "machine_generated"
    path = ROOT / "tests/fixtures/asr" / captured["fixtureFile"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == captured["fixtureSha256"]
    samples = pcm(captured["fixtureFile"])[captured["sampleStart"] * 2 : captured["sampleEnd"] * 2]
    audio = np.frombuffer(samples, dtype="<i2").astype(np.float32) / 32768
    assert hashlib.sha256(audio.tobytes()).hexdigest() == captured["float32PcmSha256"]
    segments = [
        SimpleNamespace(
            text=s["text"],
            start=s["start"],
            end=s["end"],
            words=[
                SimpleNamespace(
                    word=w["text"], start=w["start"], end=w["end"], probability=w["confidence"]
                )
                for w in s["words"]
            ],
        )
        for s in captured["segments"]
    ]
    original = [w for s in segments for w in s.words]
    assert len([w for w in original if w.start == w.end]) == 1
    # Timing inference only. Ordinary real end-to-end tests independently
    # exercise tiny's actual decoder, without this fault-injection boundary.
    monkeypatch.setattr(
        WhisperModel,
        "transcribe",
        lambda *args, **kwargs: pytest.fail("Fallback decoded replacement words"),
    )
    adapter = FasterWhisperAdapter(
        AsrSettings(model="tiny", model_root=ROOT / ".local/asr-models", cpu_threads=threads)
    )
    native_outputs = []
    original_alignment = adapter._primary_aligned_chunk

    def observed(*args: Any, **kwargs: Any) -> Any:
        result = original_alignment(*args, **kwargs)
        assert kwargs["alignment_model"] is adapter._alignment_model
        native_outputs.append([vars(w) for w in result])
        return result

    monkeypatch.setattr(adapter, "_primary_aligned_chunk", observed)
    try:
        outputs = [adapter._fallback_alignment(segments, audio, "en", None) for _ in range(3)]
        serialized = [[vars(w) for w in output] for output in outputs]
        assert serialized[0] == serialized[1] == serialized[2]
        assert len(native_outputs) == 3
        for word, before, native in zip(outputs[0], original, native_outputs[0], strict=True):
            assert word.word == before.word and word.probability == before.probability
            assert 0 <= word.start < word.end <= 28
            assert (word.start, word.end) == (native["start"], native["end"])
        assert all(a.end <= b.start for a, b in zip(outputs[0], outputs[0][1:], strict=False))
        report(
            f"tiny-captured-fallback-threads{threads}",
            {"source": captured, "words": serialized, "inferenceParameters": adapter.parameters()},
        )
    finally:
        adapter.close()


@pytest.mark.parametrize("threads", [1, 2])
def test_real_native_kernel_alignment_and_fresh_reused_state(threads: int) -> None:
    outputs = []
    environment = {
        **os.environ,
        "CT2_USE_MKL": "1",
        "CT2_PACKED_GEMM": "1",
        "MKL_ENABLE_INSTRUCTIONS": "AVX2",
        "CT2_FORCE_CPU_ISA": "AVX512",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "OMP_WAIT_POLICY": "ACTIVE",
        "GOMP_SPINCOUNT": "INFINITE",
        "MKL_CBWR": "AUTO",
        "MKL_DYNAMIC": "TRUE",
        "OMP_DYNAMIC": "TRUE",
        "ONEDNN_MAX_CPU_ISA": "AVX512_CORE_AMX",
        "DNNL_MAX_CPU_ISA": "AVX512_CORE_AMX",
        "ONEDNN_DEFAULT_FPMATH_MODE": "bf16",
        "DNNL_DEFAULT_FPMATH_MODE": "bf16",
    }
    # Conflicting inherited CPU-vendor/ISA settings must not select a different
    # backend than the admitted profile. Every real child establishes its
    # profile before import and performs fresh + post-EN/AR reused runs.
    for _ in range(2):
        run = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("asr_native_probe.py")), str(threads)],
            env=environment,
            capture_output=True,
            text=True,
            timeout=600,
            check=False,
        )
        assert run.returncode == 0, run.stderr
        outputs.append(json.loads(run.stdout))
        report(f"tiny-native-kernel-threads{threads}", outputs)
    assert outputs[0] == outputs[1]
    assert outputs[0]["completeNativeTextPreserved"] is True
    assert (
        outputs[0]["output"]["inferenceParameters"]["nativeCpuProfile"] == "onednn-avx2-strict-v4"
    )
    assert len(outputs[0]["encoderHashes"]) == 7
    environment = outputs[0]["output"]["inferenceParameters"]["nativeCpuEnvironment"]
    assert environment["OMP_WAIT_POLICY"] == "PASSIVE"
    assert environment["GOMP_SPINCOUNT"] == "0"
    assert environment["CT2_USE_MKL"] == "0"
    assert environment["CT2_PACKED_GEMM"] == "0"
    assert environment["CT2_FORCE_CPU_ISA"] == "AVX2"
    assert environment["ONEDNN_MAX_CPU_ISA"] == environment["DNNL_MAX_CPU_ISA"] == "AVX2"
    assert (
        environment["ONEDNN_DEFAULT_FPMATH_MODE"]
        == environment["DNNL_DEFAULT_FPMATH_MODE"]
        == "strict"
    )
    assert environment["MKL_DYNAMIC"] == "FALSE"
    assert environment["OMP_DYNAMIC"] == "FALSE"


@pytest.mark.parametrize("threads", [1, 2])
def test_real_coverage_drift_does_not_hide_missing_or_repeated_words(threads: int) -> None:
    import numpy as np

    from editagent_ai_worker.infrastructure.faster_whisper import uncovered_speech

    adapter = FasterWhisperAdapter(
        AsrSettings(model="small", model_root=ROOT / ".local/asr-models", cpu_threads=threads)
    )
    audio = np.frombuffer(pcm("en-coverage-boundary.wav"), dtype="<i2").astype(np.float32) / 32768
    try:
        segments, info = adapter._decode_window(audio, "en", lambda: None)
        words = adapter._aligned_chunk(segments, audio, info.language)
        gaps = uncovered_speech(audio, words, adapter._vad_options())
        assert words
        evidence = []
        for lower, upper in gaps:
            start, end = max(0, lower - 16000), min(len(audio), upper + 16000)
            verification, _ = adapter.model.transcribe(
                audio[start:end],
                language=None,
                word_timestamps=True,
                temperature=0.0,
                beam_size=adapter.settings.beam_size,
                condition_on_previous_text=False,
                vad_filter=False,
            )
            for segment in verification:
                for word in segment.words or []:
                    if lower <= start + (word.start + word.end) * 8000 < upper:
                        matches = [
                            w
                            for w in words
                            if w.word.strip() == word.word.strip()
                            and max(w.start, start / 16000 + word.start)
                            < min(w.end, start / 16000 + word.end)
                        ]
                        assert matches
                        evidence.append(word.word)
        if gaps:
            assert evidence, "Uncovered speech must have independent lexical evidence"
        adapter._verify_coverage(audio, words, lambda: None)
        adapter._verify_coverage(audio, words, lambda: None)
        # Removing actual recognized text is still an integrity failure. These
        # are model observations, never promoted to evaluation gold.
        if evidence:
            without = [w for w in words if w.word not in evidence]
            with pytest.raises(TranscriptionError, match="complete word coverage"):
                adapter._verify_coverage(audio, without, lambda: None)
        # Some supported CPU backends already cover this whole fixture. Do not
        # require a model to produce a gap. Always inject a real missing middle
        # third, retaining both outside word sequences, and independently decode
        # that original PCM. This negative path runs on every backend.
        left, right = len(words) // 3, 2 * len(words) // 3
        without = words[:left] + words[right:]
        assert 0 < left < right < len(words)
        assert uncovered_speech(audio, without, adapter._vad_options())
        with pytest.raises(TranscriptionError, match="complete word coverage"):
            adapter._verify_coverage(audio, without, lambda: None)
        report(
            f"small-coverage-drift-threads{threads}",
            {
                "words": [dataclasses.asdict(w) for w in words],
                "gaps": gaps,
                "existingWordsIndependentlyRedecoded": evidence,
                "provenance": adapter.parameters(),
                "removedWordsRejected": True,
                "removedMiddleWords": [w.word for w in words[left:right]],
            },
        )
    finally:
        adapter.close()


@pytest.mark.parametrize("model", ["tiny", "small"])
@pytest.mark.parametrize("threads", [1, 2])
def test_real_multilingual_content_and_reused_process_determinism(
    tmp_path: Path, model: Literal["tiny", "small"], threads: int
) -> None:
    adapter = FasterWhisperAdapter(
        AsrSettings(model=model, model_root=ROOT / ".local/asr-models", cpu_threads=threads)
    )
    try:
        en, ar = pcm("en.wav"), pcm("ar.wav")
        cases = {
            "english": (en, [(0, 8, "latin")]),
            "arabic": (ar, [(0, 8, "arabic")]),
            "mixed-en-ar": (en + ar, [(0, 8, "latin"), (8, 16, "arabic")]),
            "codeswitch-boundary": (
                pcm("en-chunks.wav")[: 20 * 32000] + ar + en,
                [(0, 20, "latin"), (20, 28, "arabic"), (28, 36, "latin")],
            ),
            "repeated-phrases": (en + en, [(0, 8, "latin"), (8, 16, "latin")]),
        }
        components: dict[str, Any] = {}
        for name, (samples, ranges) in cases.items():
            path = tmp_path / (name + ".wav")
            source = fixture(path, samples)
            outputs = [canonical(adapter, path, source) for _ in range(3)]
            report(f"{model}-threads{threads}-{name}", outputs)
            assert outputs[0] == outputs[1] == outputs[2], (model, threads, name)
            words = outputs[0]["transcript"]["words"]
            if name in ("english", "arabic"):
                components[name] = words
            for lower, upper, script in ranges:
                owned = [
                    word
                    for word in words
                    if lower * 2_000_000 <= word["start_us"] + word["end_us"] < upper * 2_000_000
                ]
                # These licensed excerpts contain substantial known speech. Script
                # checks reject translation/transliteration as well as empty tails.
                assert len(owned) >= (5 if script == "arabic" else 10), (model, threads, name)
                text = "".join(word["text"] for word in owned)
                if script == "arabic":
                    assert sum("\u0600" <= c <= "\u06ff" for c in text) >= 15
                else:
                    assert sum("a" <= c.lower() <= "z" for c in text) >= 25
                if name == "mixed-en-ar" or (name == "codeswitch-boundary" and lower > 0):
                    # Complete real standalone recognition must survive composition
                    # with another language: no missing, replaced or reordered words,
                    # no changed probabilities, no invented/clipped boundaries.
                    expected = components["arabic" if script == "arabic" else "english"]
                    shifted = [
                        {
                            **word,
                            "start_us": word["start_us"] - lower * 1_000_000,
                            "end_us": word["end_us"] - lower * 1_000_000,
                        }
                        for word in owned
                    ]
                    assert shifted == list(expected), (model, threads, name, script)
            assert all(0 <= w["start_us"] < w["end_us"] <= source.duration_us for w in words)
            assert all(a["end_us"] <= b["start_us"] for a, b in zip(words, words[1:], strict=False))
    finally:
        adapter.close()


@pytest.mark.parametrize("threads", [1, 2])
@pytest.mark.parametrize("input_name", ["mixed", "english-long", "arabic-long"])
def test_real_fresh_process_canonical_output_includes_confidence_and_provenance(
    tmp_path: Path, threads: int, input_name: str
) -> None:
    path = tmp_path / "mixed.wav"
    source = fixture(
        path,
        pcm("en.wav") + pcm("ar.wav")
        if input_name == "mixed"
        else pcm("en-chunks.wav" if input_name == "english-long" else "ar-long.wav"),
    )
    identity = tmp_path / "identity.json"
    identity.write_text(json.dumps(dataclasses.asdict(source)))
    outputs: list[Any] = []
    for blas_threads in (1, 2, 1):
        run = subprocess.run(
            [
                sys.executable,
                "-m",
                "editagent_ai_worker.composition.transcribe",
                "--audio",
                str(path),
                "--identity",
                str(identity),
            ],
            env={
                **os.environ,
                "EDITAGENT_ASR_MODEL": "small",
                "EDITAGENT_ASR_MODEL_ROOT": str(ROOT / ".local/asr-models"),
                "EDITAGENT_ASR_CPU_THREADS": str(threads),
                "OPENBLAS_NUM_THREADS": str(blas_threads),
                "OMP_NUM_THREADS": str(threads),
            },
            check=False,
            capture_output=True,
            text=True,
            timeout=650,
        )
        if run.returncode != 0:
            report(
                f"small-fresh-threads{threads}-{input_name}",
                {"completedRuns": outputs, "exitCode": run.returncode, "diagnostic": run.stderr},
            )
        assert run.returncode == 0, run.stderr
        output = json.loads(run.stdout)
        outputs.append((output["section"], output["inferenceParameters"]))
        report(f"small-fresh-threads{threads}-{input_name}", outputs)
    assert outputs[0] == outputs[1] == outputs[2]


def fresh_for_cross_mode(
    path: Path, source: AudioIdentity, threads: int, chunk_us: int = 24_000_000
) -> dict[str, Any]:
    identity = path.with_suffix(".identity.json")
    identity.write_text(json.dumps(dataclasses.asdict(source)))
    run = subprocess.run(
        [
            sys.executable,
            "-m",
            "editagent_ai_worker.composition.transcribe",
            "--audio",
            str(path),
            "--identity",
            str(identity),
        ],
        env={
            **os.environ,
            "EDITAGENT_ASR_MODEL": "small",
            "EDITAGENT_ASR_MODEL_ROOT": str(ROOT / ".local/asr-models"),
            "EDITAGENT_ASR_CPU_THREADS": str(threads),
            "EDITAGENT_ASR_CHUNK_US": str(chunk_us),
            "OPENBLAS_NUM_THREADS": "1",
            "OMP_NUM_THREADS": str(threads),
        },
        check=False,
        capture_output=True,
        text=True,
        timeout=650,
    )
    assert run.returncode == 0, run.stderr
    result: dict[str, Any] = json.loads(run.stdout)
    return result


def assert_fresh_matches_reused(fresh: dict[str, Any], reused: dict[str, Any]) -> None:
    from editagent_ai_worker.infrastructure.asr_model import model_identity

    transcript = reused["transcript"]
    segments = []
    for index, word in enumerate(transcript["words"]):
        canonical_word = {
            "text": word["text"],
            "startUs": str(word["start_us"]),
            "endUs": str(word["end_us"]),
            "confidence": word["confidence"],
        }
        segments.append({"id": f"word-{index}", **canonical_word, "words": [canonical_word]})
    data = {
        "language": transcript["language"],
        "languageConfidence": transcript["language_confidence"],
        "segments": segments,
    }
    if transcript.get("language_segments"):
        # Independently compare every context coordinate, raw score and model
        # identity across native reused output and the fresh serialized receipt.
        contexts = []
        for context in transcript["language_segments"]:
            expected = {
                "startUs": str(context["start_us"]),
                "endUs": str(context["end_us"]),
                "model": model_identity(context["model"]),
                "method": "ct2-source-context-v1",
                "scope": "audio_context_not_word_language",
                "status": context["status"],
            }
            if context["status"] == "dominant":
                expected.update(language=context["languages"][0], confidence=context["confidence"])
            contexts.append(expected)
        data["languageSegments"] = contexts
    # The fresh process marked its own transcript; the same marks must follow
    # from the words the reused process returned.
    lexicons = load_lexicons()
    data["disfluencies"] = {
        "detectorVersion": DETECTOR_VERSION,
        "lexicons": [{"language": x.language, "version": x.version} for x in lexicons],
        "spans": [
            {
                "type": span.type,
                "startUs": str(span.start_us),
                "endUs": str(span.end_us),
                "confidence": span.confidence,
            }
            for span in detect_disfluencies(
                tuple(Word(**word) for word in transcript["words"]),
                transcript["language"],
                lexicons,
                tuple(
                    LanguageSegment(**{**context, "languages": tuple(context["languages"])})
                    for context in transcript.get("language_segments", ())
                ),
            )
        ],
    }
    assert fresh["section"] == {
        "status": "completed",
        "provenance": reused["provenance"],
        "data": data,
    }
    assert fresh["inferenceParameters"] == reused["inferenceParameters"]


@pytest.mark.parametrize("threads", [1, 2])
def test_real_partial_context_uses_bounded_original_pcm_continuation(
    tmp_path: Path, threads: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "right-context.wav"
    copied = fixture(path, pcm("en-window-tail.wav"))
    source = AudioIdentity(
        "commons-148215183",
        "793bade8dea8492b56d266f1d6fb2997f1c936cb01c0ff5c65fe449bbe59f0f1",
        "fixture-right-context",
        copied.audio_sha256,
        615428000,
        190000000,
        220000000,
    )
    # The first 28 seconds are the EXACT original failing 190s..218s PCM.
    # A valid 26s core plus 2s overlap reproduces that window at fixture start.
    adapter = FasterWhisperAdapter(
        AsrSettings(
            model="small",
            model_root=ROOT / ".local/asr-models",
            cpu_threads=threads,
            chunk_us=26_000_000,
        )
    )
    original = adapter._aligned_chunk
    original_decode = adapter._decode_window
    decode_lengths = []
    continuation_expected = []

    def observed_decode(audio: Any, language: Any, check: Any, **options: Any) -> Any:
        decode_lengths.append(len(audio))
        decoded, info = original_decode(audio, language, check, **options)
        if len(audio) == 448000:
            _, _, valid, right_edge = adapter._alignment_state(decoded, audio)
            continuation_expected.append(not valid and right_edge)
        return decoded, info

    def observed(segments: Any, audio: Any, language: str, check: Any = None) -> Any:
        words = original(segments, audio, language, check)
        assert "".join(w.word for w in words).strip() == "".join(s.text for s in segments).strip()
        return words

    # Observation only: actual decoder, VAD, PCM read and forced alignment run.
    monkeypatch.setattr(adapter, "_aligned_chunk", observed)
    monkeypatch.setattr(adapter, "_decode_window", observed_decode)
    try:
        outputs = [canonical(adapter, path, source) for _ in range(3)]
        report(f"small-right-continuation-threads{threads}", outputs)
        assert outputs[0] == outputs[1] == outputs[2]
        assert decode_lengths.count(448000) == 3
        assert len(continuation_expected) == 3
        assert continuation_expected == [continuation_expected[0]] * 3
        # Do not require a supported CPU backend to produce a native error.
        # The exact same source is extended once iff native evidence requires
        # it; a valid initial alignment must not trigger unnecessary decoding.
        assert decode_lengths.count(480000) == sum(continuation_expected)
        assert all(length <= 480000 for length in decode_lengths)
        report(
            f"small-right-continuation-decisions-threads{threads}",
            {"sampleCounts": decode_lengths, "continuationRequired": continuation_expected},
        )
        words = outputs[0]["transcript"]["words"]
        assert all(190_000_000 <= w["start_us"] < w["end_us"] <= 220_000_000 for w in words)
        # The clipped context's U.S. is only a model hypothesis, not gold.
        # Canonical ownership must retain EVERY word from independent inference
        # on the complete owning context, not force that earlier hypothesis in.
        owner_path = tmp_path / "owning-context.wav"
        owner_copy = fixture(owner_path, pcm("en-window-tail.wav")[-6 * 32000 :])
        owner_source = dataclasses.replace(
            source,
            artifact_id="fixture-owning-context",
            audio_sha256=owner_copy.audio_sha256,
            scope_start_us=214000000,
        )
        owner = canonical(adapter, owner_path, owner_source)
        report(f"small-independent-owner-context-threads{threads}", owner)
        # Compare the exact failing right-context region. Earlier join words can
        # legitimately use an overlapping neighbor's existing native alignment.
        expected = [w for w in owner["transcript"]["words"] if w["start_us"] >= 217_000_000]
        actual = [w for w in words if w["start_us"] >= 217_000_000]
        assert actual == expected and expected
        fresh = fresh_for_cross_mode(path, source, threads, chunk_us=26_000_000)
        report(f"small-right-continuation-fresh-threads{threads}", fresh)
        assert_fresh_matches_reused(fresh, outputs[0])
    finally:
        adapter.close()


@pytest.mark.parametrize("threads", [1, 2])
def test_full_minute_languages_remain_identical_after_reusing_native_state(
    tmp_path: Path, threads: int
) -> None:
    adapter = FasterWhisperAdapter(
        AsrSettings(model="small", model_root=ROOT / ".local/asr-models", cpu_threads=threads)
    )
    inputs = {}
    for language, filename in [("en", "en-chunks.wav"), ("ar", "ar-long.wav")]:
        path = tmp_path / (language + ".wav")
        inputs[language] = (path, fixture(path, pcm(filename)))
    runs: dict[str, list[Any]] = {"en": [], "ar": []}
    try:
        for _ in range(3):
            for language, (path, source) in inputs.items():
                runs[language].append(canonical(adapter, path, source))
                report(f"small-reused-full-minute-threads{threads}", runs)
                assert runs[language][-1] == runs[language][0], (language, threads)

        for language, outputs in runs.items():
            assert outputs[0] == outputs[1] == outputs[2], (language, threads)
            assert len(outputs[0]["transcript"]["words"]) > 30
            if language == "ar":
                # The left overlapping context recognizes this word, but the
                # next core omits it. It must survive actual PCM reconciliation,
                # not merely produce the same incomplete result repeatedly.
                assert any(
                    w["text"].strip() == "المؤسسة"
                    and 44_000_000 < w["start_us"] < w["end_us"] < 51_000_000
                    for w in outputs[0]["transcript"]["words"]
                )
            path, source = inputs[language]
            fresh = fresh_for_cross_mode(path, source, threads)
            report(f"small-cross-mode-{language}-threads{threads}", fresh)
            assert_fresh_matches_reused(fresh, outputs[0])
    finally:
        adapter.close()


@pytest.mark.parametrize("model", ["tiny", "small"])
def test_original_long_recording_opening_alignment_and_repeatability(
    tmp_path: Path, model: Literal["tiny", "small"]
) -> None:
    path = tmp_path / "original-opening.wav"
    source = fixture(path, pcm("en-long-opening.wav"))
    adapter = FasterWhisperAdapter(
        AsrSettings(model=model, model_root=ROOT / ".local/asr-models", cpu_threads=2)
    )
    try:
        outputs = [canonical(adapter, path, source) for _ in range(3)]
        report(f"{model}-original-opening", outputs)
        assert outputs[0] == outputs[1] == outputs[2]
        words = outputs[0]["transcript"]["words"]
        assert len(words) > 35
        text = "".join(word["text"] for word in words).casefold()
        assert "hello" in text and "references" in text and "information" in text
        assert words[-1]["end_us"] > 25_000_000
        assert all(0 <= w["start_us"] < w["end_us"] <= 26_000_000 for w in words)
    finally:
        adapter.close()


@pytest.mark.parametrize("model", ["tiny", "small"])
def test_real_ten_minute_repeated_source_does_not_drop_chunk_content(
    tmp_path: Path, model: Literal["tiny", "small"]
) -> None:
    # A real-media long-input CI regression, not a claim this composite is the
    # original 600s commons recording. That recording is evaluated separately.
    path = tmp_path / "ten-minutes-repeated.wav"
    source = fixture(path, pcm("en-chunks.wav") * 10)
    adapter = FasterWhisperAdapter(
        AsrSettings(model=model, model_root=ROOT / ".local/asr-models", cpu_threads=2)
    )
    try:
        result = adapter.transcribe(str(path), source)
        report(
            f"{model}-ten-minute-repeated",
            {"transcript": dataclasses.asdict(result), "provenance": adapter.provenance(source)},
        )
        assert len(result.words) > 600
        assert result.words[-1].end_us > 590_000_000
        for minute in range(10):
            assert (
                sum(
                    minute * 60_000_000 <= word.start_us < (minute + 1) * 60_000_000
                    for word in result.words
                )
                > 30
            )
    finally:
        adapter.close()


@pytest.mark.parametrize("model", ["tiny", "small"])
def test_original_ten_minute_recording_preserves_complete_bounded_word_output(
    tmp_path: Path, model: Literal["tiny", "small"]
) -> None:
    import resource
    import time

    from faster_whisper.audio import decode_audio  # type: ignore[import-untyped]

    manifest = json.loads((ROOT / "tests/fixtures/asr/manifest.json").read_text())
    entry = next(f for f in manifest["fixtures"] if f["file"] == "en-original-ten-minute.flac")
    packed = ROOT / "tests/fixtures/asr" / entry["file"]
    assert hashlib.sha256(packed.read_bytes()).hexdigest() == entry["sha256"]
    audio = decode_audio(str(packed), sampling_rate=16000)
    assert len(audio) == 600 * 16000
    samples = (audio * 32768).astype("<i2").tobytes()
    assert hashlib.sha256(samples).hexdigest() == entry["canonicalWav"]["pcmSha256"]
    data = bytes.fromhex(entry["canonicalWav"]["headerHex"]) + samples
    assert len(data) == entry["canonicalWav"]["sizeBytes"]
    assert hashlib.sha256(data).hexdigest() == entry["canonicalWav"]["sha256"]
    path = tmp_path / "original-ten-minute.wav"
    path.write_bytes(data)
    del audio, samples, data
    source = AudioIdentity(
        entry["sourceId"],
        entry["sourceSha256"],
        "original-600s-regression",
        entry["canonicalWav"]["sha256"],
        615428000,
        0,
        600000000,
    )
    adapter = FasterWhisperAdapter(
        AsrSettings(model=model, model_root=ROOT / ".local/asr-models", cpu_threads=2)
    )
    start = time.monotonic()
    try:
        result = adapter.transcribe(str(path), source)
        report(
            f"{model}-original-ten-minute",
            {
                "transcript": dataclasses.asdict(result),
                "provenance": adapter.provenance(source),
                "inferenceParameters": adapter.parameters(),
                "wallMs": (time.monotonic() - start) * 1000,
                "peakProcessRssBytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
                * (1024 if sys.platform != "darwin" else 1),
                "fixture": entry,
                "accuracy": "NOT_MEASURED; no 600-second reference transcript",
            },
        )
        assert len(result.words) > 600
        assert result.words[-1].end_us > 590_000_000
        assert all(0 <= w.start_us < w.end_us <= 600_000_000 for w in result.words)
        assert all(
            a.end_us <= b.start_us for a, b in zip(result.words, result.words[1:], strict=False)
        )
        for minute in range(10):
            assert (
                sum(
                    minute * 60_000_000 <= w.start_us < (minute + 1) * 60_000_000
                    for w in result.words
                )
                > 30
            )
        assert hashlib.sha256(path.read_bytes()).hexdigest() == source.audio_sha256
    finally:
        adapter.close()


@pytest.mark.parametrize("threads", [1, 2])
@pytest.mark.parametrize(
    "capture", ["chunk-boundary-conflict.json", "chunk-boundary-punctuation.json"]
)
def test_real_native_alignment_repairs_captured_ci_boundary_without_decoding(
    threads: int, capture: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from faster_whisper import WhisperModel

    from editagent_ai_worker.domain.analysis.transcription import Word
    from editagent_ai_worker.infrastructure.faster_whisper import merge_owned_words

    captured = json.loads((ROOT / "tests/fixtures/asr" / capture).read_text())
    assert captured["createdBy"] == "machine_generated"
    path = ROOT / "tests/fixtures/asr" / captured["fixtureFile"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == captured["fixtureSha256"]

    def words(key: str) -> tuple[Word, ...]:
        return tuple(
            Word(w["text"], int(w["startUs"]), int(w["endUs"]), w["confidence"])
            for w in captured[key]
        )

    lower, boundary, upper = captured["scopeStartUs"], captured["boundaryUs"], 144_000_000
    left, right = words("observedLeftPrefix"), words("observedRightContext")
    chunks = [(lower, boundary, left), (boundary, upper, right)]
    source = AudioIdentity(
        captured["sourceId"],
        "793bade8dea8492b56d266f1d6fb2997f1c936cb01c0ff5c65fe449bbe59f0f1",
        "native-boundary-regression",
        captured["fixtureSha256"],
        615_428_000,
        lower,
        captured["scopeEndUs"],
    )
    # The previously published greedy merge must fail on the exact captured
    # native timings, independent of this machine's next decoder hypothesis.
    with pytest.raises(TranscriptionError, match="boundary"):
        merge_owned_words(chunks, source)
    expected = [w.text for w in left if 2 * lower <= w.start_us + w.end_us < 2 * boundary]
    expected += [w.text for w in right if 2 * boundary <= w.start_us + w.end_us < 2 * upper]
    monkeypatch.setattr(
        WhisperModel,
        "transcribe",
        lambda *args, **kwargs: pytest.fail("Boundary repair decoded replacement text"),
    )
    adapter = FasterWhisperAdapter(
        AsrSettings(model="tiny", model_root=ROOT / ".local/asr-models", cpu_threads=threads)
    )
    try:
        with wave.open(str(path), "rb") as audio:
            repaired = adapter._reconcile_overlaps(
                chunks, ["en", "en"], audio, source, lambda: None
            )
        result = merge_owned_words(repaired, source)
        assert [w.text for w in result] == expected
        assert all(lower <= w.start_us < w.end_us <= upper for w in result)
        assert all(a.end_us <= b.start_us for a, b in zip(result, result[1:], strict=False))
        assert hashlib.sha256(path.read_bytes()).hexdigest() == captured["fixtureSha256"]
        report(
            f"captured-{Path(capture).stem}-threads{threads}",
            {
                "words": [dataclasses.asdict(w) for w in result],
                "expectedDecoderText": expected,
                "captured": captured,
                "inferenceParameters": adapter.parameters(),
            },
        )
    finally:
        adapter.close()
