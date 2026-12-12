// Ayarlar → Yapay zekâ → Epode: kayıtlı Nularche AI komutlarını ekleme, düzenleme ve silme. Sohbette "/" ile ya da
// çiplerle çalıştırılır.

import { useState } from "react";
import { t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";
import { useEpodes, type Epode } from "./epodes.ts";

export function EpodeSettings() {
  const [list, setList] = useEpodes();
  const [edit, setEdit] = useState<Epode | null>(null);
  const save = () => {
    if (!edit || !edit.name.trim() || !edit.prompt.trim()) return;
    setList(list.some((x) => x.id === edit.id) ? list.map((x) => (x.id === edit.id ? edit : x)) : [...list, edit]);
    setEdit(null);
  };
  return (
    <div className="epode-list" data-testid="epode-settings">
      {list.map((e) =>
        edit?.id === e.id ? null : (
          <div key={e.id} className="col-template-row">
            <Icon name="wand" size={14} />
            <b>{e.name}</b>
            <span className="muted small grow ellipsis" title={e.prompt}>
              {e.prompt}
            </span>
            <button className="icon-btn" title={t("common.edit")} onClick={() => setEdit(e)}>
              <Icon name="pencil" size={13} />
            </button>
            <button className="icon-btn" title={t("common.delete")} onClick={() => setList(list.filter((x) => x.id !== e.id))}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        ),
      )}
      {edit ? (
        <div className="col-template-form">
          <input placeholder={t("epo.name")} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
          <textarea placeholder={t("epo.prompt")} rows={3} value={edit.prompt} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} />
          <div className="row">
            <button className="secondary small-btn" onClick={() => setEdit(null)}>
              {t("common.cancel")}
            </button>
            <button className="primary small-btn" disabled={!edit.name.trim() || !edit.prompt.trim()} onClick={save}>
              {t("common.save")}
            </button>
          </div>
        </div>
      ) : (
        <button className="secondary small-btn" onClick={() => setEdit({ id: Math.random().toString(36).slice(2, 10), name: "", prompt: "" })}>
          <Icon name="plus" size={13} /> {t("epo.add")}
        </button>
      )}
    </div>
  );
}
