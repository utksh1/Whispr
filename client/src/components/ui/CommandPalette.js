"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { searchCommands } from "@/lib/ui/command-search";
import { Icon } from "./Icon";

const CommandsContext = createContext(null);

/**
 * Holds the command palette (⌘K / Ctrl+K) and the commands pages contribute to it. Registrations persist
 * across navigation, so conversations stay searchable from every page once Messages has loaded them.
 * @param {{ baseCommands: Array<object>, children: React.ReactNode }} props
 */
export function CommandsProvider({ baseCommands, children }) {
  const [sources, setSources] = useState({});
  const [isOpen, setIsOpen] = useState(false);

  const register = useCallback((id, commands) => {
    setSources(previous => (previous[id] === commands ? previous : { ...previous, [id]: commands }));
  }, []);
  const open = useCallback(() => setIsOpen(true), []);

  useEffect(() => {
    function handleKey(event) {
      if (event.key?.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      event.preventDefault();
      setIsOpen(value => !value);
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const commands = useMemo(() => [...baseCommands, ...Object.values(sources).flat()], [baseCommands, sources]);
  const value = useMemo(() => ({ register, open }), [register, open]);
  return <CommandsContext value={value}>
    {children}
    <CommandPalette isOpen={isOpen} onClose={() => setIsOpen(false)} commands={commands} />
  </CommandsContext>;
}

function useCommands() {
  const value = useContext(CommandsContext);
  if (!value) throw new Error("Command palette hooks must be used inside CommandsProvider");
  return value;
}

/** Adds (or replaces) a page's commands under `id`. Pass a memoized array. */
export function useRegisterCommands(id, commands) {
  const { register } = useCommands();
  useEffect(() => { register(id, commands); }, [id, commands, register]);
}

export const useOpenCommandPalette = () => useCommands().open;

function CommandPalette({ isOpen, onClose, commands }) {
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    if (isOpen && !node.open) node.showModal();
    if (!isOpen && node.open) node.close();
  }, [isOpen]);

  return <dialog ref={dialog} className="dialog palette" aria-label="Command palette" onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    {/* Remounted on each opening, so the query and selection start fresh. */}
    {isOpen && <PaletteBody commands={commands} onClose={onClose} />}
  </dialog>;
}

function PaletteBody({ commands, onClose }) {
  const router = useRouter();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const results = useMemo(() => searchCommands(commands, query), [commands, query]);
  const selected = Math.min(active, Math.max(results.length - 1, 0));
  const optionId = index => `${listId}-option-${index}`;

  // Only keyboard moves scroll the list; hovering an option must not move it under the pointer.
  const keyboardMove = useRef(false);
  useEffect(() => {
    if (!keyboardMove.current) return;
    keyboardMove.current = false;
    document.getElementById(optionId(selected))?.scrollIntoView({ block: "nearest" });
  });

  function run(command) {
    if (!command) return;
    onClose();
    if (command.href) router.push(command.href);
    else command.run?.();
  }

  function handleKeyDown(event) {
    const moves = { ArrowDown: 1, ArrowUp: -1 };
    if (event.key in moves && results.length) {
      event.preventDefault();
      keyboardMove.current = true;
      setActive((selected + moves[event.key] + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(results[selected]);
    }
  }

  return <div className="palette-body">
    <div className="palette-search">
      <Icon name="search" />
      <input role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={results.length ? optionId(selected) : undefined} aria-label="Search commands"
        placeholder="Jump to a page, conversation or action…" autoFocus value={query} spellCheck={false}
        onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={handleKeyDown} />
      <kbd>Esc</kbd>
    </div>
    <ul id={listId} role="listbox" aria-label="Results" className="palette-list scroll-pane">
      {results.map((command, index) => {
        const heading = command.group !== results[index - 1]?.group ? command.group : null;
        return <li key={command.id} role="presentation">
          {heading && <p className="palette-group" aria-hidden="true">{heading}</p>}
          <div id={optionId(index)} role="option" aria-selected={index === selected} className="palette-option"
            onPointerMove={() => { if (index !== selected) setActive(index); }} onClick={() => run(command)}>
            <Icon name={command.icon ?? "arrow_right"} />
            <span className="palette-label">{command.label}</span>
            {command.hint && <span className="palette-hint">{command.hint}</span>}
            <Icon name="arrow_right" className="palette-enter" />
          </div>
        </li>;
      })}
    </ul>
    {!results.length && <p className="palette-empty" role="status">Nothing matches “{query.trim()}”.</p>}
    <p className="palette-foot" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> to move <kbd>↵</kbd> to open</p>
  </div>;
}
