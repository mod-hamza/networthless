import { toast } from "sonner";
import type { ActionResult } from "./actions";

/** Shows a toast for an action result. Resolves true on success. */
export async function notify(pending: Promise<ActionResult>, success?: string): Promise<boolean> {
  try {
    const result = await pending;
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    if (success) toast.success(success);
    return true;
  } catch {
    toast.error("Something went wrong. Try again.");
    return false;
  }
}
