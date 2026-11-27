"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Anim } from "@/components/anim/lottie";
import { celebrate } from "@/components/celebrate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createTemplateAction,
  loadQuickAddData,
  submitQuickAdd,
  applyTemplateAction,
  type QuickAddData,
} from "@/app/quick-add-actions";
import type { TemplateView } from "@/server/services/templates";
import { parseQuickAdd } from "@/lib/parse/quick-add";
import { ParseChips } from "./quick-add/parse-chips";
import { QuickAddFields } from "./quick-add/quick-add-fields";
import { TemplateRow } from "./quick-add/template-row";
import {
  applyParse,
  categoriesFor,
  EMPTY_FORM,
  NO_CATEGORY,
  readLastAccount,
  takeFirstAddCelebration,
  todayLocal,
  writeLastAccount,
  type QuickAddForm,
} from "./quick-add/model";

type Props = {
  /** Called after a successful add when "Add another" is off. Lets the host close the sheet. */
  onDone?: () => void;
};

export function QuickAddSlot({ onDone }: Props) {
  const [data, setData] = useState<QuickAddData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [today, setToday] = useState("");
  const [text, setText] = useState("");
  const [form, setForm] = useState<QuickAddForm>(EMPTY_FORM);
  const [addAnother, setAddAnother] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const amountRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    loadQuickAddData().then((res) => {
      if (!alive) return;
      if ("error" in res) {
        setLoadError(res.error);
        return;
      }
      const now = todayLocal();
      const last = readLastAccount();
      const start = res.data.accounts.find((a) => a.id === last) ?? res.data.accounts[0];
      setData(res.data);
      setTemplates(res.data.templates);
      setToday(now);
      setForm((f) => ({ ...f, accountId: start?.id ?? "", date: now }));
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), 1000);
    return () => clearTimeout(t);
  }, [flash]);

  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const knownCurrencies = useMemo(() => [...new Set(accounts.map((a) => a.currency))], [accounts]);
  const accountCurrency = accounts.find((a) => a.id === form.accountId)?.currency ?? "";
  const categories = useMemo(
    () => categoriesFor(data?.categories ?? [], form.type),
    [data, form.type],
  );
  const parsed = useMemo(
    () =>
      text.trim()
        ? parseQuickAdd(text, { today: today || todayLocal(), defaultCurrency: accountCurrency, knownCurrencies })
        : null,
    [text, today, accountCurrency, knownCurrencies],
  );

  function onTextChange(value: string) {
    setText(value);
    if (!value.trim()) return;
    const now = today || todayLocal();
    const p = parseQuickAdd(value, { today: now, defaultCurrency: accountCurrency, knownCurrencies });
    setForm((f) => applyParse(f, p, accounts, now, readLastAccount()));
  }

  function onFieldChange(patch: Partial<QuickAddForm>) {
    if (patch.accountId) writeLastAccount(patch.accountId);
    setForm((f) => ({ ...f, ...patch }));
  }

  /** Shared success path for a new entry, from the form or a template. */
  function afterAdd(message: string) {
    setFlash(true);
    toast.success(message);
    if (takeFirstAddCelebration()) celebrate("coin");
    setText("");
    setForm((f) => ({ ...f, amount: "", payee: "" }));
    if (addAnother) {
      amountRef.current?.focus();
    } else {
      onDone?.();
    }
  }

  async function submit() {
    if (pending || !form.accountId) return;
    if (!form.amount.trim()) {
      setError("Enter an amount.");
      amountRef.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    const res = await submitQuickAdd({
      accountId: form.accountId,
      amount: form.amount,
      type: form.type,
      date: form.date || today,
      categoryId: form.categoryId === NO_CATEGORY ? null : form.categoryId,
      payeeName: form.payee,
    });
    setPending(false);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    afterAdd("Saved");
  }

  async function applyTemplate(t: TemplateView) {
    if (pending) return;
    setPending(true);
    setError(null);
    const res = await applyTemplateAction({ templateId: t.id, date: form.date || today });
    setPending(false);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    afterAdd(`Added ${t.name}`);
  }

  async function saveTemplate() {
    const name = saveName.trim();
    if (pending) return;
    if (!name) {
      setError("Name the template first.");
      return;
    }
    if (!form.accountId || !form.amount.trim()) {
      setError("Enter an amount and account before saving a template.");
      return;
    }
    setPending(true);
    setError(null);
    const res = await createTemplateAction({
      name,
      amount: form.amount,
      type: form.type,
      accountId: form.accountId,
      categoryId: form.categoryId === NO_CATEGORY ? null : form.categoryId,
      payeeName: form.payee,
    });
    setPending(false);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    setTemplates((ts) => [...ts, res.template]);
    setSaveOpen(false);
    setSaveName("");
    toast.success(`Saved template ${name}`);
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submit();
  }

  if (loadError) {
    return <p className="px-4 text-sm text-destructive">{loadError} Refresh the page to try again.</p>;
  }
  if (!data) {
    return <p className="px-4 text-sm text-muted-foreground">Loading...</p>;
  }
  if (accounts.length === 0) {
    return <p className="px-4 text-sm text-muted-foreground">Add an account first. Then quick add has somewhere to put things.</p>;
  }

  return (
    <div className="grid gap-4">
      {flash && (
        <div className="flex justify-center" aria-live="polite">
          <Anim name="check-pop" size={72} />
        </div>
      )}

      <form onSubmit={onSubmit} className="grid gap-4 px-4" aria-label="Quick add">
        <div className="grid gap-2">
          <Input
            aria-label="Quick entry"
            placeholder='coffee 15 AED yesterday @Starbucks #treat'
            autoComplete="off"
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
          />
          <ParseChips parsed={parsed} />
        </div>

        <QuickAddFields
          form={form}
          accounts={accounts}
          categories={categories}
          amountRef={amountRef}
          onChange={onFieldChange}
        />

        <div className="flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={addAnother}
              onChange={(e) => setAddAnother(e.target.checked)}
              className="size-4 accent-primary"
            />
            Add another
          </label>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving..." : "Add"}
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>

      <TemplateRow
        templates={templates}
        busy={pending}
        onUse={applyTemplate}
        saveOpen={saveOpen}
        onToggleSave={() => setSaveOpen((v) => !v)}
        saveName={saveName}
        onSaveNameChange={setSaveName}
        onSave={saveTemplate}
        canSave={Boolean(form.accountId && form.amount.trim())}
      />
    </div>
  );
}
