import * as React from "react";
import { cn } from "@/lib/utils";

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div className="relative w-full overflow-x-auto">
      <table data-slot="table" className={cn("w-full caption-bottom text-sm", className)} {...props} />
    </div>
  );
}
const TableHeader = ({ className, ...props }: React.ComponentProps<"thead">) => <thead className={cn("[&_tr]:border-b-2 [&_tr]:border-foreground", className)} {...props} />;
const TableBody = ({ className, ...props }: React.ComponentProps<"tbody">) => <tbody className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
const TableFooter = ({ className, ...props }: React.ComponentProps<"tfoot">) => <tfoot className={cn("border-t bg-muted/50 font-medium", className)} {...props} />;
const TableRow = ({ className, ...props }: React.ComponentProps<"tr">) => (
  <tr className={cn("border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted", className)} {...props} />
);
const TableHead = ({ className, ...props }: React.ComponentProps<"th">) => (
  <th className={cn("h-9 px-3 text-left align-middle text-xs font-semibold text-muted-foreground", className)} {...props} />
);
const TableCell = ({ className, ...props }: React.ComponentProps<"td">) => <td className={cn("px-3 py-2 align-middle", className)} {...props} />;
const TableCaption = ({ className, ...props }: React.ComponentProps<"caption">) => (
  <caption className={cn("mt-3 text-sm text-muted-foreground", className)} {...props} />
);

export { Table, TableHeader, TableBody, TableFooter, TableRow, TableHead, TableCell, TableCaption };
