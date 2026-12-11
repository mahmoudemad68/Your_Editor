"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "../cn";
import { useMessages } from "../i18n";
import { SearchField } from "../ui/fields";
import { Kbd } from "../ui/surfaces";
import { globalCopy } from "./copy";

export interface Command {
  id: string;
  label: string;
  run: () => void;
  keys?: string;
}

export function CommandPalette({ commands }: { commands: readonly Command[] }) {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const filter = query.trim().toLocaleLowerCase(language);
  const visible = commands.filter(({ label }) =>
    label.toLocaleLowerCase(language).includes(filter),
  );
  const index = Math.min(selected, visible.length - 1);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (index >= 0)
      document.getElementById(`${list}-${index}`)?.scrollIntoView?.({ block: "nearest" });
  }, [index, list]);

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || index < 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((index + visible.length + (event.key === "ArrowDown" ? 1 : -1)) % visible.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      visible[index]?.run();
    }
  }

  return (
    <div className="grid gap-ui-12">
      <SearchField
        ref={input}
        label={copy.search}
        placeholder={copy.placeholder}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={visible.length > 0}
        aria-controls={list}
        aria-activedescendant={index < 0 ? undefined : `${list}-${index}`}
        onKeyDown={keyDown}
      />
      <ul
        id={list}
        role="listbox"
        aria-label={copy.search}
        hidden={visible.length === 0}
        className="max-h-[min(35dvh,20rem)] overflow-y-auto overscroll-contain"
      >
        {visible.map((command, option) => (
          <li
            id={`${list}-${option}`}
            key={command.id}
            role="option"
            aria-selected={index === option}
            className={cn(
              "ui-label flex min-h-ui-44 cursor-pointer items-center justify-between gap-ui-8 rounded-6 px-ui-8 hover:bg-action-neutral-hover",
              index === option && "bg-status-info-surface text-text-primary",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={command.run}
          >
            {command.label}
            {command.keys && <Kbd>{command.keys}</Kbd>}
          </li>
        ))}
      </ul>
      {index < 0 && (
        <p role="status" className="ui-label text-text-secondary">
          {copy.noCommands}
        </p>
      )}
      <div className="ui-caption flex flex-wrap gap-ui-8 border-t border-border-default pt-ui-8 text-text-secondary">
        <span>
          <Kbd>↑ / ↓</Kbd> {copy.move}
        </span>
        <span>
          <Kbd>Enter</Kbd> {copy.select}
        </span>
        <span>
          <Kbd>Esc</Kbd> {copy.close}
        </span>
      </div>
    </div>
  );
}
