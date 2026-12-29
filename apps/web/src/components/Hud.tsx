"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useGame, type Connection } from "@/store/game";

/**
 * What lies over the city's canvas while you walk: the chat in the bottom-left
 * corner, who is here in the top-right, and a card of the controls behind the
 * `?`. Plain React over the store; the engine is never touched from here.
 *
 * The canvas keeps the keyboard. The chat input takes it only while it is
 * open, and tells the store so (`typing`), and stops every key it gets from
 * reaching the window handlers the engine installed.
 */
const CHAT_SHOW = 8;
/** a line fades out this long after it was said, unless the panel is awake */
const CHAT_FADE_MS = 20_000;
const CHAT_MAX = 200;
const CHAT_COUNT_FROM = 150;
const HELP_KEY = "gamlastan.help-seen";

const STATUS: Record<Connection, string | null> = {
  online: null,
  connecting: "connecting…",
  full: "room full",
  offline: "offline — you walk alone",
  error: "connection lost",
};

export function Hud() {
  return (
    <div className="hud" aria-live="off">
      <Chat />
      <Players />
      <Help />
    </div>
  );
}

/* ---- chat, bottom-left ------------------------------------------------- */

function Chat() {
  const messages = useGame((s) => s.messages);
  const sendChat = useGame((s) => s.sendChat);
  const setTyping = useGame((s) => s.setTyping);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [awake, setAwake] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);

  // Enter, anywhere but a field, opens the input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // the clock the fade is judged by: once a second while there is a line young enough to fade
  const youngest = messages.length ? messages[messages.length - 1]!.at : 0;
  useEffect(() => {
    if (!youngest || Date.now() - youngest > CHAT_FADE_MS) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t - youngest > CHAT_FADE_MS + 1000) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [youngest]);

  // newest line in view
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages]);

  // the store's flag goes with the focus, never with a render
  const onFocus = useCallback(() => {
    setOpen(true);
    setTyping(true);
  }, [setTyping]);
  const onBlur = useCallback(() => {
    setOpen(false);
    setTyping(false);
  }, [setTyping]);
  useEffect(() => () => setTyping(false), [setTyping]);

  const send = () => {
    const clean = text.trim();
    if (clean) sendChat(clean);
    setText("");
    input.current?.blur();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // the engine's window handlers never hear a key typed in here
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setText("");
      input.current?.blur();
    }
  };
  const onKeyUp = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
  };

  const shown = messages.slice(-CHAT_SHOW);
  const lively = open || awake;

  return (
    <section
      className={`hud-chat${open ? " is-open" : ""}${lively ? " is-awake" : ""}`}
      onMouseEnter={() => setAwake(true)}
      onMouseLeave={() => setAwake(false)}
      aria-label="Chat"
    >
      <div ref={log} className="hud-chat-log" role="log" aria-live="polite">
        {shown.map((m) => (
          <p key={m.id} className={`hud-chat-line${m.mine ? " is-mine" : ""}${!lively && now - m.at > CHAT_FADE_MS ? " is-old" : ""}`}>
            <b>{m.name}</b> <span>{m.text}</span>
          </p>
        ))}
      </div>
      <div className="hud-chat-row">
        <input
          ref={input}
          type="text"
          className="hud-chat-input"
          maxLength={CHAT_MAX}
          placeholder={open ? "say something… (Esc closes)" : "Enter to chat"}
          value={text}
          autoComplete="off"
          spellCheck={false}
          aria-label="Say something to everyone here"
          onChange={(e) => setText(e.target.value.slice(0, CHAT_MAX))}
          onFocus={onFocus}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
        />
        {open && text.length >= CHAT_COUNT_FROM && (
          <span className={`hud-chat-count${text.length >= CHAT_MAX ? " is-full" : ""}`}>
            {text.length}/{CHAT_MAX}
          </span>
        )}
      </div>
    </section>
  );
}

/* ---- who is here, top-right -------------------------------------------- */

function Players() {
  const players = useGame((s) => s.players);
  const connection = useGame((s) => s.connection);
  const selfId = useGame((s) => s.selfId);
  const [open, setOpen] = useState(false);
  const status = STATUS[connection];
  const n = players.length;

  return (
    <section className="hud-players" aria-label="Who is here">
      <button type="button" className="hud-pill" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {n} here
      </button>
      {status && <span className="hud-status">{status}</span>}
      {open && (
        <ul className="hud-players-list">
          {n === 0 && <li className="is-dim">nobody yet</li>}
          {players.map((p) => (
            <li key={p.id} className={p.id === selfId ? "is-me" : undefined}>
              {p.name}
              {p.id === selfId ? " (you)" : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---- the controls, behind the ? ---------------------------------------- */

const CONTROLS: [string, string][] = [
  ["WASD / arrows", "walk"],
  ["Shift", "run"],
  ["E", "get in or out of the car"],
  ["G", "next car, at the wheel"],
  ["Space", "jump"],
  ["mouse", "look (click the city to lock the pointer)"],
  ["wheel", "camera in and out"],
  ["Enter", "chat"],
  ["P", "the map over the roofs, and back"],
];

function Help() {
  const [open, setOpen] = useState(false);

  // a first visit opens the card by itself
  useEffect(() => {
    let seen = true;
    try {
      seen = window.localStorage.getItem(HELP_KEY) === "1";
    } catch {
      /* no storage: the card stays shut */
    }
    if (!seen) setOpen(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    try {
      window.localStorage.setItem(HELP_KEY, "1");
    } catch {
      /* not remembered, then */
    }
  }, []);

  // Escape shuts the card, and the engine does not see that press
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  return (
    <>
      <button type="button" className="hud-help-btn" aria-label={open ? "Hide the controls" : "Show the controls"} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        ?
      </button>
      {open && (
        <section className="hud-help" role="dialog" aria-label="Controls">
          <h2>How to walk</h2>
          <dl>
            {CONTROLS.map(([k, what]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="hud-help-close" onClick={close}>
            Got it
          </button>
        </section>
      )}
    </>
  );
}
