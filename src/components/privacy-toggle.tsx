"use client";

import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHydratedPrivacy } from "@/components/money";
import { usePrivacy } from "@/stores/privacy";

export function PrivacyToggle() {
  const { hidden } = useHydratedPrivacy();
  const toggle = usePrivacy((s) => s.toggle);
  const label = hidden ? "Show amounts" : "Hide amounts";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" onClick={toggle} aria-label={label} aria-pressed={hidden}>
          {hidden ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
