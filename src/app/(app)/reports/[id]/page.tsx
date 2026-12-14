import Link from "next/link";
import { notFound } from "next/navigation";
import { ReportChart } from "@/components/charts/report-chart";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getContext } from "@/server/auth/session";
import { NotFoundError } from "@/server/errors";
import { runSavedReport } from "@/server/services/report-definitions";

export const metadata = { title: "Report" };

export default async function SavedReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();
  let data;
  try {
    data = await runSavedReport(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError || (e instanceof Error && e.name === "ValidationError")) notFound();
    throw e;
  }
  const { report, result } = data;
  return (
    <div className="space-y-4">
      <PageHeader
        title={report.name}
        description={`${result.dateFrom} to ${result.dateTo}`}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/reports?tab=saved">All reports</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <a href={`/api/reports/${report.id}/pdf`} download>
                Export PDF
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <a href={`/api/reports/${report.id}/pdf?mask=1`} download>
                PDF, amounts masked
              </a>
            </Button>
          </>
        }
      />
      <Card className="p-4">
        <ReportChart result={result} chartType={report.chartType} />
      </Card>
    </div>
  );
}
