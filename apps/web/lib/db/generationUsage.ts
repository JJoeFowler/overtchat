import "server-only";
import { noteError } from "@overtchat/shared/diagnostics";
import { db } from "@/lib/db/client";
import {
  generationUsage,
  type NewGenerationUsageRow,
} from "@/lib/db/schema";

/**
 * Stores what a request to a model used and cost.
 *
 * It must not fail the reply it belongs to, which the person has already read.
 * So an error only means that these costs are missing from the statistics. It
 * is noted in the log with the database's own words, which hold no part of a
 * chat.
 *
 * @param values - The row, with the prices of this moment, since they may
 *   change later.
 * @returns Whether it was stored. Most callers don't need to know.
 */
export function tryRecordGenerationUsage(
  values: NewGenerationUsageRow,
): boolean {
  try {
    db.insert(generationUsage).values(values).run();
    return true;
  } catch (error) {
    noteError("usage", "recording a reply's usage failed", error);
    console.error("[generation-usage]", error);
    return false;
  }
}
