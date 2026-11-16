"use client";

import { motion, MotionConfig } from "motion/react";
import { Children, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

/** Wrap the app: motion honors OS reduced-motion for transforms. */
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

/** Page fade + slide-in, re-keyed on pathname. */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const reduced = useReducedMotion();
  return (
    <motion.div
      key={pathname}
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

/** Staggers direct children in. Pass any elements; each is wrapped. */
export function StaggerList({
  children,
  className,
  as = "div",
  step = 0.04,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul" | "ol";
  step?: number;
}) {
  const reduced = useReducedMotion();
  const Wrap = motion[as];
  const Item = as === "div" ? motion.div : motion.li;
  return (
    <Wrap
      className={className}
      initial={reduced ? false : "hidden"}
      animate="show"
      variants={{ show: { transition: { staggerChildren: step } } }}
    >
      {Children.map(children, (c) => (
        <Item variants={{ hidden: { opacity: 0, y: 6 }, show: { opacity: 1, y: 0, transition: { duration: 0.18 } } }}>{c}</Item>
      ))}
    </Wrap>
  );
}
