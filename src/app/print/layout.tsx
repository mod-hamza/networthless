export const dynamic = "force-dynamic";
export const metadata = { title: "Report", robots: { index: false } };

/** Chrome-free shell for PDF rendering: no nav, no header, print-friendly page rules. */
export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[900px] bg-background p-6 text-foreground">
      <style>{`
        @page { size: A4; margin: 0; }
        @media print {
          .nw-nodrag { display: none !important; }
          .nw-avoid-break { break-inside: avoid; }
        }
      `}</style>
      {children}
    </div>
  );
}
