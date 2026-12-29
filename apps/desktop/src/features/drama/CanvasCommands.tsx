import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { X } from "lucide-react";
import { Button, Select, Textarea } from "../../components/ui";
import type { ImageBoard } from "./image-board";
import type { Review } from "./canvas-queue";
import { useStudio } from "./studio-layout";

function Quote({ review }: { review: Review }) {
  const { t } = useTranslation();
  const { card, quote, referenceTitle, decide } = review;
  const price = (n: number) => `USD ${Number(n.toPrecision(12))}`;
  const rate = quote.unit === "second" ? t("drama.perSecond", { price: price(quote.price) }) : price(quote.price);
  return <section className="canvas-quote" aria-label={t("drama.confirm")}>
    <strong>{card.title}</strong>
    <small>{[card.job?.model, quote.resolution, quote.seconds && `${quote.seconds}s`, quote.seconds && card.job?.ratio].filter(Boolean).join(" · ")}</small>
    {referenceTitle && <small>{t("drama.references")} · {referenceTitle}</small>}
    <p>{card.job?.prompt}</p>
    <strong>{rate}{quote.unit === "second" && quote.seconds ? ` × ${quote.seconds} = ${price(quote.seconds * quote.price)}` : ""}</strong>
    <footer>
      <Button size="sm" variant="ghost" onClick={() => decide(false)}>{t("common.cancel")}</Button>
      <Button size="sm" variant="primary" onClick={() => decide(true)}>{t("drama.confirmSend")}</Button>
    </footer>
  </section>;
}

export function CanvasCommands({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  const { binding, models, show } = studio.choices;
  const selected = state.nodes.filter(n => state.selection.includes(n.id)).map(n => n.title).join(" · ");
  const form = useRef<HTMLFormElement>(null);
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => { if (studio.focusRequest && studio.open) form.current?.querySelector("textarea")?.focus(); }, [studio.focusRequest, studio.open]);
  useEffect(() => { if (history.current) history.current.scrollTop = history.current.scrollHeight; }, [state.history, state.pending, state.review]);
  return <section className="canvas-commands" aria-label={t("drama.creation")}>
    <div className="canvas-log" ref={history} role="log">
      <p>{t("drama.railHint")}</p>
      {state.history.map(({ user, reply }, i) => <div key={i}><p>{user}</p><div>{reply}</div></div>)}
      {state.pending && <div><p>{state.pending}</p><small>{t(state.stopping ? "drama.stopping" : state.review ? "drama.status.awaiting_confirmation" : "drama.status.running")}</small></div>}
      {state.review && <Quote review={state.review} />}
    </div>
    <form ref={form} onSubmit={event => {
      event.preventDefault();
      if (!binding) { show(); return; }
      void board.send(binding);
    }}>
      {selected && <Button size="sm" variant="ghost" title={selected} onClick={() => board.update({ selection: [] })} type="button">
        <span>{selected}</span><X size={13} />
      </Button>}
      <Textarea rows={4} maxLength={8000} aria-label={t("drama.creation")} placeholder={t("drama.describe")}
        value={state.draft} onChange={event => board.update({ draft: event.target.value })}
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) form.current?.requestSubmit(); } }} />
      <div><Button size="sm" type="button" variant="ghost" title={models.modelId} onClick={show}>{models.modelId}</Button>
        <Select value={state.ratio} aria-label={t("drama.ratio")} onChange={e => board.update({ ratio: e.target.value })}>
          {["16:9", "9:16", "1:1", "4:3", "3:4"].map(value => <option key={value}>{value}</option>)}
        </Select>
      </div>
      <footer><small>{binding ? t("drama.charge") : t("drama.chooseModel", { id: models.modelId })}</small>
        {state.pending ? <Button type="button" size="sm" disabled={state.stopping} onClick={board.stop}>{t("drama.stopQueue")}</Button>
          : <Button type="submit" variant="primary" disabled={state.loading || !!state.error || !state.draft.trim()}>{t("drama.submit")}</Button>}
      </footer>
    </form>
  </section>;
}
