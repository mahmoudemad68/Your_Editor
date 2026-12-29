"use client";

import { Check, Minus } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import {
  FONT_ROLE_HINTS,
  type FontApi,
  type FontFailure,
  type FontRecord,
  type FontRoleHint,
  type FontSelection,
  type SelectedFont,
} from "../../contracts/fonts-port";
import type { ProjectRecord } from "../../project-contract";
import { useMessages } from "../i18n";
import type { HashOptions } from "../sha256-file";
import type { SignedPutRequest, SignedPutResult } from "../signed-upload";
import { displayText, isolateText } from "../text/display-text";
import { Badge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/choices";
import { ErrorState, Skeleton } from "../ui/surfaces";
import { useFontCopy } from "./copy";
import { FontPreview } from "./font-preview";
import { FontUploads } from "./font-uploads";

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly failure: FontFailure }
  | { readonly status: "ready"; readonly fonts: readonly FontRecord[] };

/** Equal choices give equal text, in any order. */
const choiceKey = (choice: FontSelection) =>
  choice &&
  choice
    .map(({ fontId, roles }) => `${fontId}:${FONT_ROLE_HINTS.filter((r) => roles.includes(r))}`)
    .sort()
    .join("|");

/**
 * The font library of one project, and the choice of which fonts the AI may use. The API checks
 * the role of the person again for every change.
 */
export function ProjectFonts({
  project,
  api,
  hashFile,
  putObject,
}: {
  project: Pick<ProjectRecord, "id" | "role">;
  api: FontApi;
  hashFile: (file: Blob, options?: HashOptions) => Promise<string>;
  putObject?: (request: SignedPutRequest) => Promise<SignedPutResult>;
}) {
  const t = useMessages();
  const copy = useFontCopy();
  const canEdit = project.role !== "viewer";
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [saved, setSaved] = useState<FontSelection>(null);
  const [choice, setChoice] = useState<FontSelection>(null);
  const [save, setSave] = useState<"idle" | "saving" | "saved" | FontFailure>("idle");

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState({ status: "loading" });
      const [fonts, selection] = await Promise.all([
        api.list(project.id, signal),
        api.selection(project.id, signal),
      ]);
      if (signal?.aborted) return;
      if (!fonts.ok) return setState({ status: "failed", failure: fonts });
      if (!selection.ok) return setState({ status: "failed", failure: selection });
      setSaved(selection.data);
      setChoice(selection.data);
      setState({ status: "ready", fonts: fonts.data });
    },
    [api, project.id],
  );
  useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, [load]);

  const fonts = state.status === "ready" ? state.fonts : [];
  const changed = choiceKey(choice) !== choiceKey(saved);
  const selected = new Map(
    (choice ?? fonts.map((font): SelectedFont => ({ fontId: font.id, roles: [] }))).map((entry) => [
      entry.fontId,
      entry.roles,
    ]),
  );
  const allowed = fonts.filter((font) => selected.has(font.id)).length;

  function change(edit: (next: Map<string, FontRoleHint[]>) => void) {
    const next = new Map(selected);
    edit(next);
    setChoice([...next].map(([fontId, roles]) => ({ fontId, roles })));
    // A running save stays running: a second one could overtake it.
    setSave((current) => (current === "saving" ? current : "idle"));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed || choice === null || save === "saving") return;
    setSave("saving");
    const result = await api.saveSelection(project.id, choice);
    if (result.ok) {
      setSaved(result.data);
      // A tick that was set during the request stays, and is still unsaved.
      setChoice((current) => (current === choice ? result.data : current));
    }
    setSave(result.ok ? "saved" : result);
  }

  const card = (font: FontRecord) => (
    <FontCard
      key={font.id}
      projectId={project.id}
      font={font}
      api={api}
      roles={selected.get(font.id) ?? null}
      onChange={
        canEdit
          ? (roles) => change((next) => (roles ? next.set(font.id, roles) : next.delete(font.id)))
          : null
      }
    />
  );
  const uploaded = fonts.filter((font) => font.source === "project");
  const number = new Intl.NumberFormat(t.locale);

  return (
    <div className="grid min-w-0 gap-ui-20 pt-ui-8">
      <header>
        <h2 className="text-latin-heading-2 font-semibold tracking-tight">{copy.title}</h2>
        <p className="ui-body mt-ui-8 max-w-prose text-text-secondary">
          {canEdit ? copy.intro : copy.viewerIntro}
        </p>
      </header>
      {canEdit && state.status === "ready" ? (
        <FontUploads
          projectId={project.id}
          api={api}
          hashFile={hashFile}
          putObject={putObject}
          addedMessage={choice === null ? copy.added : copy.addedOff}
          onAdded={(font) =>
            setState((current) =>
              current.status === "ready" && !current.fonts.some(({ id }) => id === font.id)
                ? { ...current, fonts: [...current.fonts, font] }
                : current,
            )
          }
        />
      ) : null}
      {state.status === "loading" ? (
        <div aria-busy="true">
          <p role="status">{copy.loading}</p>
          <div aria-hidden="true" className="mt-ui-12 grid gap-ui-16 lg:grid-cols-2">
            <Skeleton />
            <Skeleton />
          </div>
        </div>
      ) : state.status === "failed" ? (
        <div role="alert">
          <ErrorState
            context="media"
            title={copy.loadFailed}
            description={copy.failures[state.failure.code]}
            action={
              <Button size="md" onClick={() => void load()}>
                {t.common.retry}
              </Button>
            }
          />
        </div>
      ) : (
        <form className="grid min-w-0 gap-ui-20" onSubmit={(event) => void submit(event)}>
          <div className="grid justify-items-start gap-ui-8">
            {choice === null ? (
              <Banner variant="info" description={copy.neverSaved} />
            ) : allowed === 0 ? (
              <Banner variant="warning" description={copy.noneAllowed} />
            ) : null}
            {canEdit ? (
              <Checkbox
                label={copy.allFonts}
                checked={allowed === fonts.length}
                mixed={allowed > 0 && allowed < fonts.length}
                onChange={() => {
                  const all = allowed < fonts.length;
                  change((next) => {
                    for (const { id } of fonts) {
                      if (!all) next.delete(id);
                      else if (!next.has(id)) next.set(id, []);
                    }
                  });
                }}
              />
            ) : null}
            <p className="text-sm text-text-secondary">
              {copy.allowed(number.format(allowed), number.format(fonts.length))}
            </p>
          </div>
          <FontGroup title={copy.projectFonts}>
            {uploaded.length > 0 ? (
              uploaded.map(card)
            ) : (
              <li className="rounded-12 border border-dashed border-border-strong p-ui-20 text-sm">
                <p className="font-medium">{copy.noProjectFonts}</p>
                <p className="mt-ui-4 text-text-secondary">{copy.noProjectFontsBody}</p>
              </li>
            )}
          </FontGroup>
          <FontGroup title={copy.includedFonts}>
            {fonts.filter((font) => font.source === "default").map(card)}
          </FontGroup>
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-ui-12">
              {/* Not `disabled`: the button keeps the focus while it saves. */}
              <Button
                type="submit"
                variant="primary"
                size="lg"
                aria-disabled={!changed || save === "saving" || undefined}
              >
                {save === "saving" ? copy.saving : copy.save}
              </Button>
              <p role="status" className="text-sm text-text-secondary">
                {save === "saving"
                  ? ""
                  : changed
                    ? copy.unsaved
                    : save === "saved"
                      ? copy.saved
                      : ""}
              </p>
              {typeof save === "object" ? (
                <p role="alert" className="text-sm text-status-danger-text">
                  {copy.failures[save.code]}
                </p>
              ) : null}
            </div>
          ) : null}
        </form>
      )}
    </div>
  );
}

function FontGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h3 id={id} className="text-latin-heading-3 font-semibold">
        {title}
      </h3>
      <ul className="mt-ui-12 grid min-w-0 gap-ui-16 lg:grid-cols-2">{children}</ul>
    </section>
  );
}

function FontCard({
  projectId,
  font,
  api,
  roles,
  onChange,
}: {
  projectId: string;
  font: FontRecord;
  api: FontApi;
  /** Null: the AI may not use this font. */
  roles: FontRoleHint[] | null;
  /** Null for a Viewer. */
  onChange: ((roles: FontRoleHint[] | null) => void) | null;
}) {
  const t = useMessages();
  const copy = useFontCopy();
  const id = useId();
  const number = new Intl.NumberFormat(t.locale, { useGrouping: false });
  const list = new Intl.ListFormat(t.locale, { type: "unit" });
  const scriptNames = new Intl.DisplayNames(t.locale, { type: "script" });
  const styles = font.styles.map((style) => copy.styleNames[style]);
  const [lightest, heaviest] = [font.weights[0] ?? 400, font.weights.at(-1) ?? 400];
  // A static file is one weight and style of its family, so the name says which.
  const name = isolateText(
    font.variable
      ? font.family
      : [
          displayText(font.family),
          number.format(lightest),
          ...(font.styles.includes("normal") ? [] : styles),
        ].join(" "),
  );
  const tags = font.tags.map((tag) => copy.tagNames[tag]);

  return (
    <li className="grid min-w-0 content-start gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-16">
      <h4 id={id} className="overflow-anywhere text-latin-heading-4 font-semibold">
        <bdi>{displayText(font.family)}</bdi>
      </h4>
      <FontPreview projectId={projectId} font={font} name={name} api={api} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-ui-12 gap-y-ui-4 text-sm">
        <Detail label={copy.weights}>
          {font.variable
            ? copy.variable(`${number.format(lightest)}–${number.format(heaviest)}`)
            : font.weights.map((weight) => number.format(weight)).join(" ")}
        </Detail>
        <Detail label={copy.styles}>{list.format(styles)}</Detail>
        <Detail label={copy.scripts}>
          {font.scripts.length > 0
            ? list.format(font.scripts.map((script) => scriptNames.of(script) ?? script))
            : copy.noScripts}
        </Detail>
        <Detail label={copy.tags}>{tags.length > 0 ? list.format(tags) : copy.noTags}</Detail>
        {font.displayFilename ? (
          <Detail label={copy.file}>
            <bdi>{displayText(font.displayFilename)}</bdi>
          </Detail>
        ) : null}
      </dl>
      {font.arabicFallback ? (
        <p className="text-sm text-text-secondary">{copy.arabicFallback}</p>
      ) : null}
      <Licence font={font} />
      {onChange ? (
        <div className="grid gap-ui-8 border-t border-border-default pt-ui-12">
          <Checkbox
            label={copy.allow(name)}
            checked={roles !== null}
            onChange={(event) => onChange(event.target.checked ? [] : null)}
          />
          {roles ? (
            <fieldset aria-describedby={`${id}-hint`} className="min-w-0 ps-ui-8">
              <legend className="ui-label">{copy.hints(name)}</legend>
              <p id={`${id}-hint`} className="ui-caption text-text-secondary">
                {copy.hintsHelp}
              </p>
              <div className="mt-ui-4 flex flex-wrap gap-ui-4">
                {FONT_ROLE_HINTS.map((role) => (
                  <Checkbox
                    key={role}
                    label={copy.roles[role]}
                    checked={roles.includes(role)}
                    onChange={(event) =>
                      onChange(
                        FONT_ROLE_HINTS.filter((other) =>
                          other === role ? event.target.checked : roles.includes(other),
                        ),
                      )
                    }
                  />
                ))}
              </div>
            </fieldset>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap gap-ui-8 border-t border-border-default pt-ui-12">
          <Badge tone={roles ? "success" : "neutral"}>
            {roles ? (
              <Check aria-hidden="true" size={14} strokeWidth={2} />
            ) : (
              <Minus aria-hidden="true" size={14} strokeWidth={2} />
            )}
            {roles ? copy.isAllowed : copy.notAllowed}
          </Badge>
          {roles?.map((role) => (
            <Badge key={role} tone="info">
              {copy.roles[role]}
            </Badge>
          ))}
        </div>
      )}
    </li>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-secondary">{label}</dt>
      <dd className="overflow-anywhere min-w-0">{children}</dd>
    </>
  );
}

/** The font's author wrote this text and link. The API allows only an HTTP(S) link. */
function Licence({ font }: { font: FontRecord }) {
  const copy = useFontCopy();
  if (!font.licenseDescription && !font.licenseUrl)
    return <p className="text-sm text-text-secondary">{copy.noLicence}</p>;
  return (
    <details className="text-sm">
      <summary className="ui-label min-h-ui-24 cursor-pointer rounded-4">{copy.licence}</summary>
      <div className="mt-ui-4 grid justify-items-start gap-ui-4 text-text-secondary">
        {font.licenseDescription ? (
          <p dir="auto" className="overflow-anywhere">
            {displayText(font.licenseDescription)}
          </p>
        ) : null}
        {font.licenseUrl ? (
          <a
            href={font.licenseUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="inline-flex min-h-ui-24 items-center underline underline-offset-2"
          >
            {copy.licenceLink}
          </a>
        ) : null}
        <p className="ui-caption">{copy.licenceNote}</p>
      </div>
    </details>
  );
}
