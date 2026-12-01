import { NextResponse } from "next/server";
import { isPdfConversionAvailable } from "@/lib/xlsx-to-pdf";

export async function GET() {
  // `pdf` tells the deploy check whether the PAR/ICS/RIS preview can render.
  // On hosts without LibreOffice this is false and those routes fall back to
  // the HTML form; the bundled Docker image installs it.
  const pdf = await isPdfConversionAvailable();

  return NextResponse.json(
    {
      success: true,
      data: {
        status: "ok",
        pdf,
        timestamp: new Date().toISOString(),
      },
    },
    { status: 200 }
  );
}
