"use server";

import { revalidatePath } from "next/cache";
import { getContext } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { createDebtPlan, deleteDebtPlan, runDebtPlan, updateDebtPlan } from "@/server/services/debt-plans";
import { baselineForecast } from "@/server/services/forecast";
import { creditCardCycle, simulateExtraPayment } from "@/server/services/loans";
import { compareScenarios, createScenario, deleteScenario, runScenario, updateScenario } from "@/server/services/scenarios";
import {
  type Adj,
  type CardCycleDTO,
  type CompareDTO,
  type DebtRunDTO,
  type ForecastDTO,
  type LoanSimDTO,
  type ScenarioRunDTO,
  toCardCycleDTO,
  toCompareDTO,
  toDebtRunDTO,
  toForecastDTO,
  toLoanSimDTO,
  toScenarioRunDTO,
} from "./dto";

export type Res<T> = { error: string } | { ok: true; data: T };

async function run<T>(fn: () => Promise<T>, revalidate = false): Promise<Res<T>> {
  try {
    const data = await fn();
    if (revalidate) revalidatePath("/planning");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

type Horizon = 3 | 6 | 12;

export async function forecastAction(input: { horizonMonths: Horizon; accountIds?: string[] }): Promise<Res<ForecastDTO>> {
  return run(async () => toForecastDTO(await baselineForecast(await getContext(), input)));
}

export async function runScenarioAction(input: { id?: string; adjustments?: Adj[]; horizonMonths: Horizon }): Promise<Res<ScenarioRunDTO>> {
  return run(async () =>
    toScenarioRunDTO(
      await runScenario(await getContext(), { id: input.id, adjustments: input.adjustments, options: { horizonMonths: input.horizonMonths } }),
    ),
  );
}

export async function compareScenariosAction(input: { ids: string[]; horizonMonths: Horizon }): Promise<Res<CompareDTO>> {
  return run(async () => toCompareDTO(await compareScenarios(await getContext(), { ids: input.ids, options: { horizonMonths: input.horizonMonths } })));
}

export async function saveScenarioAction(input: { id?: string; name: string; horizonMonths: Horizon; adjustments: Adj[] }): Promise<Res<{ id: string }>> {
  return run(async () => {
    const ctx = await getContext();
    const row = input.id
      ? await updateScenario(ctx, { id: input.id, name: input.name, horizonMonths: input.horizonMonths, adjustments: input.adjustments })
      : await createScenario(ctx, { name: input.name, horizonMonths: input.horizonMonths, adjustments: input.adjustments });
    return { id: row.id };
  }, true);
}

export async function deleteScenarioAction(id: string): Promise<Res<null>> {
  return run(async () => {
    await deleteScenario(await getContext(), { id });
    return null;
  }, true);
}

export async function runDebtAction(input: {
  planId?: string;
  strategy: "snowball" | "avalanche" | "custom";
  extraAmount: string;
  accountIds: string[];
}): Promise<Res<DebtRunDTO>> {
  return run(async () => toDebtRunDTO(await runDebtPlan(await getContext(), input)));
}

export async function saveDebtPlanAction(input: {
  id?: string;
  name: string;
  strategy: "snowball" | "avalanche" | "custom";
  extraAmount: string;
  accountIds: string[];
}): Promise<Res<{ id: string }>> {
  return run(async () => {
    const ctx = await getContext();
    const { id, ...rest } = input;
    const row = id ? await updateDebtPlan(ctx, { id, ...rest }) : await createDebtPlan(ctx, rest);
    return { id: row.id };
  }, true);
}

export async function deleteDebtPlanAction(id: string): Promise<Res<null>> {
  return run(async () => {
    await deleteDebtPlan(await getContext(), { id });
    return null;
  }, true);
}

export async function simulateLoanAction(input: {
  accountId: string;
  extraMonthly: string;
  oneOffMonth: number | null;
  oneOffAmount: string | null;
}): Promise<Res<LoanSimDTO>> {
  return run(async () =>
    toLoanSimDTO(
      await simulateExtraPayment(await getContext(), {
        accountId: input.accountId,
        extraMonthly: input.extraMonthly,
        extraOneOff: input.oneOffMonth && input.oneOffAmount ? { month: input.oneOffMonth, amount: input.oneOffAmount } : undefined,
      }),
    ),
  );
}

export async function cardCycleAction(accountId: string): Promise<Res<CardCycleDTO>> {
  return run(async () => toCardCycleDTO(await creditCardCycle(await getContext(), { accountId })));
}
