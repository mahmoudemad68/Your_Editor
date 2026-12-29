"use client";

import { CircleAlert, CircleCheck, LoaderCircle, RotateCw } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { FontApi, FontFailure, FontFailureCode, FontRecord } from "../../contracts/fonts-port";
import { useMessages } from "../i18n";
import type { HashOptions } from "../sha256-file";
import type { SignedPutRequest, SignedPutResult } from "../signed-upload";
import { displayText, isolateText } from "../text/display-text";
import { Button } from "../ui/button";
import { useFontCopy } from "./copy";
import { FONT_ACCEPT, uploadFont } from "./upload-font";

/** The same file can succeed later. */
const TEMPORARY: ReadonlySet<FontFailureCode> = new Set([
  "upload_mismatch",
  "rate_limited",
  "busy",
  "storage_unavailable",
  "unavailable",
]);

interface Entry {
  readonly key: number;
  readonly file: File;
  readonly state: "uploading" | "checking" | "added" | FontFailure;
}

/** Uploads the chosen files one after another. The API checks one font of an account at a time. */
export function FontUploads({
  projectId,
  api,
  hashFile,
  putObject,
  onAdded,
  addedMessage,
}: {
  projectId: string;
  api: FontApi;
  hashFile: (file: Blob, options?: HashOptions) => Promise<string>;
  putObject?: (request: SignedPutRequest) => Promise<SignedPutResult>;
  onAdded: (font: FontRecord) => void;
  addedMessage: string;
}) {
  const t = useMessages();
  const copy = useFontCopy();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const queue = useRef(Promise.resolve());
  const nextKey = useRef(0);
  const [entries, setEntries] = useState<readonly Entry[]>([]);

  function start({ key, file }: Pick<Entry, "key" | "file">) {
    const show = (state: Entry["state"]) =>
      setEntries((previous) =>
        previous.some((entry) => entry.key === key)
          ? previous.map((entry) => (entry.key === key ? { ...entry, state } : entry))
          : [...previous, { key, file, state }],
      );
    show("uploading");
    queue.current = queue.current.then(async () => {
      const result = await uploadFont({ api, hashFile, putObject }, projectId, file, () =>
        show("checking"),
      );
      show(result.ok ? "added" : result);
      if (result.ok) onAdded(result.data);
    });
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="grid min-w-0 justify-items-start gap-ui-8 rounded-12 border border-border-default bg-surface p-ui-20"
    >
      <h3 id={`${id}-title`} className="text-latin-heading-3 font-semibold">
        {copy.uploadTitle}
      </h3>
      <p id={`${id}-help`} className="max-w-prose text-sm text-text-secondary">
        {copy.uploadHelp}
      </p>
      <label
        htmlFor={`${id}-input`}
        className="ui-label inline-flex min-h-ui-36 cursor-pointer items-center rounded-6 border border-border-strong bg-surface-raised px-ui-12 hover:bg-action-neutral-hover has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-border-focus"
      >
        {copy.choose}
        <input
          ref={input}
          id={`${id}-input`}
          type="file"
          multiple
          accept={FONT_ACCEPT}
          aria-describedby={`${id}-help`}
          className="sr-only"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            for (const file of files) start({ key: nextKey.current++, file });
          }}
        />
      </label>
      <div aria-live="polite" className="w-full min-w-0">
        {entries.length > 0 ? (
          <ul aria-label={copy.uploads} className="grid gap-ui-8">
            {entries.map(({ key, file, state }) => {
              const failure = typeof state === "string" ? null : state;
              const busy = state === "uploading" || state === "checking";
              const Icon = failure ? CircleAlert : busy ? LoaderCircle : CircleCheck;
              return (
                <li
                  key={key}
                  className="flex min-w-0 items-start gap-ui-8 rounded-8 bg-surface-sunken p-ui-12 text-sm"
                >
                  <Icon
                    aria-hidden="true"
                    size={18}
                    strokeWidth={1.5}
                    className={
                      failure
                        ? "mt-0.5 shrink-0 text-status-danger-text"
                        : busy
                          ? "mt-0.5 shrink-0 text-status-info-text motion-safe:animate-spin"
                          : "mt-0.5 shrink-0 text-status-success-text"
                    }
                  />
                  <div className="grid min-w-0 justify-items-start gap-ui-4">
                    <bdi className="overflow-anywhere font-medium">{displayText(file.name)}</bdi>
                    <p className={failure ? "text-status-danger-text" : "text-text-secondary"}>
                      {failure
                        ? copy.failures[failure.code]
                        : state === "uploading"
                          ? copy.uploading
                          : state === "checking"
                            ? copy.checking
                            : addedMessage}
                      {failure?.retryAfterSeconds
                        ? ` ${copy.waitSeconds(
                            new Intl.NumberFormat(t.locale).format(failure.retryAfterSeconds),
                          )}`
                        : null}
                    </p>
                    {failure && TEMPORARY.has(failure.code) ? (
                      <Button
                        size="sm"
                        icon={<RotateCw size={14} strokeWidth={1.5} />}
                        onClick={() => {
                          // This button goes away. Keep the keyboard position in this section.
                          input.current?.focus();
                          start({ key, file });
                        }}
                      >
                        {copy.retryUpload(isolateText(file.name))}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
