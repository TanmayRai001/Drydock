"use client";

import { useSearchParams } from "next/navigation";
import { ScanApp } from "./ScanApp";

/**
 * Reads ?repo= and ?example= and mounts a fresh ScanApp whenever they change, so the URL
 * decides what the page shows (back/forward and shared links behave as expected).
 */
export function ScanRoute() {
  const params = useSearchParams();
  const repo = params.get("repo");
  const example = params.get("example");
  return <ScanApp key={`${repo ?? ""}|${example ?? ""}`} initialRepo={repo} initialExample={example} />;
}
