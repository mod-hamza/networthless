# UI kit

Receipt-inspired: ultramarine, highlighter yellow, ruled blocks, mono figures. Small motion. All motion respects `prefers-reduced-motion` (`useReducedMotion`, `MotionConfig reducedMotion="user"`, CSS `motion-reduce:`).

## Animations
- `<Anim name loop? size? staticFrame? onComplete? />` (`components/anim/lottie.tsx`). Names: `empty-wallet coin-drop confetti-burst loading-coin sad-piggy check-pop`. JSON in `public/lottie/`, fetched lazily and cached. Reduced motion: one static frame (`staticFrame`, default 0).
- `celebrate("confetti" | "coin")` (`components/celebrate.ts`): one-shot fullscreen overlay. Goal reached = confetti; budget under / transaction saved = coin. No-op under reduced motion. `<CelebrateHost/>` is mounted by the (app) layout.

## Commands and shortcuts
- `registerCommand({ id, label, group?, icon?, shortcut?, keywords?, run })` returns unregister. Call in a `useEffect`. Exported from `components/command-palette.tsx` (impl in `command-registry.ts`).
- Ctrl/Cmd+K palette (nav, theme, privacy, registered commands). `?` shortcuts dialog. Shift+H privacy. Add rows to `SHORTCUTS` in `command-palette.tsx`.
- `<Fab/>`: bottom-right button, opens a bottom Sheet containing `<QuickAddSlot/>` (`quick-add-slot.tsx`, fill this). `openQuickAdd()` opens it from anywhere; palette command "Quick add" exists.
- `<AppShellClient/>` mounts palette, FAB, celebrate host, and `usePrivacyTitle()` (masks amounts in `document.title`).

## Components
- `EmptyState { anim, title, body?, action?, loop?, className? }`
- `PageHeader { title, description?, actions? }`
- `StatCard { label, value?, format?, sensitive?, hint?, children? }`: count-up number. `sensitive` masks in privacy mode. Pass `<Money/>` as children for money.
- `Skeleton` (div, `className` for size)
- `Money`: unchanged API; blur-fades when privacy toggles.
- `motion.tsx`: `MotionProvider` (root), `PageTransition` (app layout), `<StaggerList as? step?>` staggers direct children.
- Nav: active pill uses motion `layoutId`. `Button` has press-scale.

## ui/ additions (shadcn-style, Radix via `radix-ui`)
`select` (Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel), `tabs`, `badge` (variant: default|secondary|outline|destructive), `popover`, `checkbox`, `switch`, `textarea`, `table` (Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption, TableFooter), `progress` (`value` 0-100, animated fill), `separator`, `scroll-area`, `command` (cmdk wrapper: CommandDialog, CommandInput, CommandList, CommandItem, ...), `alert-dialog` (AlertDialog, Trigger, Content, Header, Footer, Title, Description, Action, Cancel).

## Hooks (`src/hooks`)
`useReducedMotion()`, `useCountUp(target, duration?)`, `usePrivacyTitle()`.

## Rules
Copy: dry on empty states and headers, plain on errors and money. Amounts only via `<Money/>`.
