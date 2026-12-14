"use client";

import { useState, useTransition } from "react";
import { BotIcon, KeyRoundIcon, MicIcon, ScanLineIcon, TagsIcon, Trash2Icon, ZapIcon, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Anim } from "@/components/anim/lottie";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { EGRESS_DESCRIPTIONS, EGRESS_LEVELS, type EgressLevel } from "@/server/ai/egress";
import { KIND_LABELS, MODEL_PRESETS, STT_MODEL_PRESETS, type AiPurpose, type PresetKind } from "@/server/ai/presets";
import {
  deleteProviderAction,
  saveProviderAction,
  setCapAction,
  stepUpAction,
  testProviderAction,
  type ActionResult,
} from "./actions";

type ProviderView = {
  purpose: AiPurpose;
  configured: boolean;
  kind: string | null;
  model: string | null;
  baseURL: string | null;
  egress: EgressLevel;
  allowPrivate: boolean;
  keySet: boolean;
  enabled: boolean;
};
type Spend = { month: string; usedCents: number; capCents: number; percent: number; warn: boolean; inputTokens: number; outputTokens: number };

const CARDS: { purpose: AiPurpose; title: string; icon: LucideIcon; blurb: string }[] = [
  { purpose: "agent", title: "Agent", icon: BotIcon, blurb: "Chat, natural-language entry and tool use. Stays disabled until this is set." },
  { purpose: "categorization", title: "Categorization", icon: TagsIcon, blurb: "Last resort after your rules and learned corrections. Picks from your own categories only." },
  { purpose: "ocr", title: "Receipt OCR", icon: ScanLineIcon, blurb: "Local Tesseract keeps images on your server. A vision model reads messy receipts better." },
  { purpose: "stt", title: "Voice", icon: MicIcon, blurb: "Speech to text for voice notes, via any OpenAI-compatible transcription endpoint." },
];


function kindsFor(purpose: AiPurpose): { value: string; label: string }[] {
  if (purpose === "stt") {
    return [
      { value: "openai", label: KIND_LABELS.openai },
      { value: "openai_compatible", label: "OpenAI-compatible (local Whisper, Groq, ...)" },
    ];
  }
  const llm = (Object.keys(KIND_LABELS) as PresetKind[]).map((k) => ({ value: k, label: KIND_LABELS[k] }));
  return purpose === "ocr" ? [{ value: "tesseract", label: "Tesseract (local, no key)" }, ...llm] : llm;
}

function ProviderCard({ meta, view, canManage }: { meta: (typeof CARDS)[number]; view: ProviderView; canManage: boolean }) {
  const Icon = meta.icon;
  const kinds = kindsFor(meta.purpose);
  const [kind, setKind] = useState(view.kind ?? (meta.purpose === "ocr" ? "tesseract" : kinds[0].value));
  const [model, setModel] = useState(view.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [baseURL, setBaseURL] = useState(view.baseURL ?? "");
  const [egress, setEgress] = useState<EgressLevel>(view.egress);
  const [allowPrivate, setAllowPrivate] = useState(view.allowPrivate);
  const [error, setError] = useState<string | null>(null);
  const [needStepUp, setNeedStepUp] = useState(false);
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [test, setTest] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
  const [pending, start] = useTransition();

  const local = kind === "tesseract";
  const compatible = kind === "openai_compatible";
  const presets = meta.purpose === "stt" ? STT_MODEL_PRESETS : (MODEL_PRESETS[kind as PresetKind] ?? []);
  const listId = `models-${meta.purpose}`;

  const handle = (r: ActionResult, ok: string) => {
    if (r.ok) {
      setError(null);
      setNeedStepUp(false);
      setApiKey("");
      setClearKey(false);
      toast.success(ok);
      return true;
    }
    if (r.stepUpRequired) setNeedStepUp(true);
    else setError(r.error);
    return false;
  };

  const save = () =>
    start(async () => {
      setError(null);
      setTest(null);
      handle(
        await saveProviderAction({ purpose: meta.purpose, kind, model, apiKey, clearKey, baseURL, egress, allowPrivate }),
        "Saved",
      );
    });

  const confirmStepUp = () =>
    start(async () => {
      const r = await stepUpAction(pw, code);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setPw("");
      setCode("");
      setNeedStepUp(false);
      setError(null);
      toast.success("Confirmed. Save again.");
    });

  const runTest = () =>
    start(async () => {
      setTest(null);
      setTest(await testProviderAction(meta.purpose));
    });

  const remove = () =>
    start(async () => {
      handle(await deleteProviderAction(meta.purpose), "Removed");
      setTest(null);
    });

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Icon className="mt-0.5 size-5 text-primary" />
            <div>
              <CardTitle>{meta.title}</CardTitle>
              <CardDescription>{meta.blurb}</CardDescription>
            </div>
          </div>
          <Badge variant={view.configured ? "default" : "outline"}>{view.configured ? "Configured" : "Not set"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Provider</Label>
            <Select value={kind} onValueChange={(v) => { setKind(v); setTest(null); }} disabled={!canManage}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((k) => (
                  <SelectItem key={k.value} value={k.value}>
                    {k.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!local ? (
            <div className="space-y-1.5">
              <Label htmlFor={`model-${meta.purpose}`}>Model</Label>
              <Input
                id={`model-${meta.purpose}`}
                list={listId}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={presets[0] ?? "model id"}
                autoComplete="off"
                disabled={!canManage}
              />
              <datalist id={listId}>
                {presets.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <p className="text-xs text-muted-foreground">Pick a suggestion or type any model id.</p>
            </div>
          ) : null}
        </div>

        {!local && (compatible || meta.purpose === "stt") && kind !== "openai" ? (
          <div className="space-y-1.5">
            <Label htmlFor={`url-${meta.purpose}`}>Base URL</Label>
            <Input
              id={`url-${meta.purpose}`}
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              placeholder="http://localhost:11434/v1"
              autoComplete="off"
              disabled={!canManage}
            />
          </div>
        ) : null}

        {!local ? (
          <div className="space-y-1.5">
            <Label htmlFor={`key-${meta.purpose}`} className="flex items-center gap-2">
              <KeyRoundIcon className="size-3.5" /> API key
              {view.keySet && !clearKey ? <Badge variant="secondary">key set</Badge> : null}
            </Label>
            <Input
              id={`key-${meta.purpose}`}
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={view.keySet ? "Leave blank to keep the stored key" : compatible ? "Optional for local servers" : "Paste your key"}
              autoComplete="new-password"
              disabled={!canManage}
            />
            <p className="text-xs text-muted-foreground">Stored encrypted. Write-only: it is never shown again.</p>
            {view.keySet ? (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} disabled={!canManage} />
                Remove the stored key on save
              </label>
            ) : null}
          </div>
        ) : null}

        {!local ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">What may leave this server</legend>
            {EGRESS_LEVELS.map((lvl) => (
              <label key={lvl} className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="radio"
                  name={`egress-${meta.purpose}`}
                  value={lvl}
                  checked={egress === lvl}
                  onChange={() => setEgress(lvl)}
                  disabled={!canManage}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium capitalize">{lvl}</span>
                  <span className="block text-xs text-muted-foreground">{EGRESS_DESCRIPTIONS[lvl]}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}

        {compatible || meta.purpose === "stt" ? (
          <div className="flex items-start justify-between gap-3 rounded-md border p-3">
            <div>
              <Label htmlFor={`priv-${meta.purpose}`}>Allow private network address</Label>
              <p className="text-xs text-muted-foreground">Needed for Ollama or LM Studio on localhost or your LAN. Off blocks private ranges.</p>
            </div>
            <Switch id={`priv-${meta.purpose}`} checked={allowPrivate} onCheckedChange={setAllowPrivate} disabled={!canManage} />
          </div>
        ) : null}

        {needStepUp ? (
          <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3">
            <p className="text-sm">Confirm your password to change keys or endpoints.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" autoComplete="current-password" aria-label="Password" />
              <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="2FA code (if enabled)" autoComplete="one-time-code" aria-label="2FA code" />
            </div>
            <Button size="sm" onClick={confirmStepUp} disabled={pending || !pw}>
              Confirm
            </Button>
          </div>
        ) : null}

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} disabled={pending || !canManage || (!local && !model.trim())}>
            Save
          </Button>
          <Button variant="outline" onClick={runTest} disabled={pending || !view.configured}>
            <ZapIcon className="size-4" /> Test
          </Button>
          {view.configured ? (
            <Button variant="ghost" onClick={remove} disabled={pending || !canManage}>
              <Trash2Icon className="size-4" /> Remove
            </Button>
          ) : null}
          {test ? (
            test.ok ? (
              <span className="flex items-center gap-1 text-sm text-primary" role="status">
                <Anim name="check-pop" size={28} /> Works, {test.latencyMs} ms
              </span>
            ) : (
              <span className="text-sm text-destructive" role="status">
                Failed after {test.latencyMs} ms{test.error ? `: ${test.error}` : ""}
              </span>
            )
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function SpendCard({ spend, canManage }: { spend: Spend; canManage: boolean }) {
  const [dollars, setDollars] = useState((spend.capCents / 100).toFixed(2));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const used = (spend.usedCents / 100).toFixed(2);
  const save = () =>
    start(async () => {
      const n = Number(dollars);
      if (!Number.isFinite(n) || n < 0) {
        setError("Enter an amount of 0 or more");
        return;
      }
      const r = await setCapAction(n);
      if (r.ok) {
        setError(null);
        toast.success("Cap updated");
      } else setError(r.error);
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Monthly spend cap</CardTitle>
        <CardDescription>
          AI calls stop at the cap. You get one warning at 80%. Costs are estimates from a built-in price table; unknown and local models count as free.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-baseline justify-between text-sm">
          <span>
            ${used} of ${(spend.capCents / 100).toFixed(2)} in {spend.month}
          </span>
          <span className={spend.warn ? "text-destructive" : "text-muted-foreground"}>{Math.min(100, Math.round(spend.percent))}%</span>
        </div>
        <Progress value={spend.percent} aria-label="Spend this month" />
        <p className="text-xs text-muted-foreground">
          {spend.inputTokens.toLocaleString()} input and {spend.outputTokens.toLocaleString()} output tokens this month.
        </p>
        <div className="flex items-end gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="cap">Cap (USD)</Label>
            <Input id="cap" inputMode="decimal" className="w-32" value={dollars} onChange={(e) => setDollars(e.target.value)} disabled={!canManage} />
          </div>
          <Button onClick={save} disabled={pending || !canManage}>
            Save cap
          </Button>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  );
}

export function ProvidersForm({ providers, spend }: { providers: ProviderView[]; spend: Spend }) {
  return (
    <div className="space-y-4">
      <SpendCard spend={spend} canManage />
      {CARDS.map((meta) => {
        const view = providers.find((p) => p.purpose === meta.purpose) as ProviderView;
        return <ProviderCard key={meta.purpose} meta={meta} view={view} canManage />;
      })}
    </div>
  );
}
