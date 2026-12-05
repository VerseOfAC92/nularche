// Uygulama içi metin sorma ve seçim pencereleri. Electron `window.prompt()` desteklemediği için (her zaman boş döner)
// metin isteyen her yer bunu kullanır. `AskHost` App içinde bir kez çizilir; `askText` ve `askChoice` sonucu bir Promise
// ile döndürür.

import { useEffect, useState } from "react";
import { t } from "./i18n/index.ts";

interface AskRequest {
  message: string;
  value: string;
  placeholder?: string;
  resolve: (v: string | null) => void;
}

let show: ((r: AskRequest) => void) | null = null;

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
}

interface ChoiceRequest {
  title: string;
  options: ChoiceOption<string>[];
  remember?: string;
  resolve: (v: { value: string; remember: boolean } | null) => void;
}

let showChoice: ((r: ChoiceRequest) => void) | null = null;

/** Birkaç seçenekten birini sordurur; `remember` verilirse "hep böyle yap" kutusu çıkar. Vazgeçilirse null. */
export function askChoice<T extends string>(title: string, options: ChoiceOption<T>[], remember?: string): Promise<{ value: T; remember: boolean } | null> {
  return new Promise((resolve) => {
    if (!showChoice) return resolve(options[0] ? { value: options[0].value, remember: false } : null);
    showChoice({ title, options, remember, resolve: resolve as ChoiceRequest["resolve"] });
  });
}

export function ChoiceHost() {
  const [req, setReq] = useState<ChoiceRequest | null>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    showChoice = (r) => {
      setReq((cur) => (cur?.resolve(null), r));
      setRemember(false);
    };
    return () => {
      showChoice = null;
    };
  }, []);
  if (!req) return null;
  const done = (value: string | null) => {
    req.resolve(value === null ? null : { value, remember });
    setReq(null);
  };
  return (
    <div className="overlay" onMouseDown={() => done(null)}>
      <div className="dialog small-dialog choice-dialog" role="dialog" aria-label={req.title} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && done(null)}>
        <h3>{req.title}</h3>
        <div className="choice-list">
          {req.options.map((o, i) => (
            <button key={o.value} className={i === 0 ? "primary" : "secondary"} autoFocus={i === 0} onClick={() => done(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
        {req.remember && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {req.remember}
          </label>
        )}
      </div>
    </div>
  );
}

/** Kullanıcıdan tek satır metin ister; vazgeçilirse null. */
export function askText(message: string, value = "", placeholder?: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (show) show({ message, value, placeholder, resolve });
    else resolve(window.prompt(message, value));
  });
}

export function AskHost() {
  const [req, setReq] = useState<AskRequest | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    show = (r) => {
      setReq((cur) => (cur?.resolve(null), r));
      setText(r.value);
    };
    return () => {
      show = null;
    };
  }, []);
  if (!req) return null;
  const done = (v: string | null) => {
    req.resolve(v);
    setReq(null);
  };
  return (
    <div className="overlay" onMouseDown={() => done(null)}>
      <form className="dialog small-dialog" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => (e.preventDefault(), done(text))}>
        <label className="field">
          <span>{req.message}</span>
          <input autoFocus value={text} placeholder={req.placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), done(null))} onFocus={(e) => e.target.select()} />
        </label>
        <div className="dialog-actions">
          <span className="grow" />
          <button type="button" className="secondary" onClick={() => done(null)}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary">
            {t("common.ok")}
          </button>
        </div>
      </form>
    </div>
  );
}
