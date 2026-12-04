import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { MAX_CUSTOM_INSTRUCTIONS_LENGTH, readCustomInstructions, saveCustomInstructions } from "@/lib/custom-instructions";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ instructions: readCustomInstructions() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const instructions = (body as { instructions?: unknown } | null)?.instructions;
  if (typeof instructions !== "string") {
    return NextResponse.json({ error: "instructions must be a string" }, { status: 400 });
  }
  if (instructions.length > MAX_CUSTOM_INSTRUCTIONS_LENGTH) {
    return NextResponse.json({ error: `instructions must be at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters` }, { status: 413 });
  }

  try {
    saveCustomInstructions(instructions);
    return NextResponse.json({ instructions });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
