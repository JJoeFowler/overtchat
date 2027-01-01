/**
 * The setting for how much the error log keeps: what kind of error it was, or
 * also the full messages, which can contain private text. This file reads it,
 * changes it and tells this page's own error notes about it.
 */

import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { ERROR_DETAIL_PATH, setFullErrors, type ErrorDetail } from "@overtchat/shared/diagnostics";
import { apiUrl } from "@/lib/api-url";

/**
 * Reads or changes the setting. Both answer with what now applies, and this
 * page's own notes follow that at once, so a change counts without a reload.
 *
 * @param init - The method and body of a change. Nothing for reading.
 * @returns The setting as the server has it.
 * @throws {Error} When the server refuses, with the status, or can't be
 *   reached. This page's notes then stay as they were.
 */
async function request(init?: RequestInit): Promise<ErrorDetail> {
  const response = await fetch(apiUrl(ERROR_DETAIL_PATH), { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const detail = (await response.json()) as ErrorDetail;
  setFullErrors(detail.fullErrors);
  return detail;
}

/**
 * Loads the setting. The app also runs it at the start, for its effect on the
 * notes.
 */
export const errorDetailQuery = queryOptions({
  queryKey: ["errorDetail"] as const,
  queryFn: () => request(),
});

/**
 * Changes the setting. The server only lets an administrator do it.
 *
 * The server's answer goes straight into the cache of `errorDetailQuery`, so
 * the switch shows what was saved without loading it again. After a failure the
 * cache still has the old value.
 *
 * @returns The mutation. It takes the new setting.
 */
export function useChangeErrorDetail() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (detail: ErrorDetail) => request({
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(detail),
    }),
    onSuccess: (detail) => client.setQueryData(errorDetailQuery.queryKey, detail),
  });
}
