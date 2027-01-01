import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * The page's store of loaded data. What was loaded counts as fresh for a
 * minute.
 *
 * Failed queries and changes are noted in the log here, in one place, so that
 * none of them has to do it itself. Of a query only the first part of its key
 * is noted, which names the kind of data, because the rest can hold more than
 * that, such as IDs. For a change only its error is noted.
 */
export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) =>
      noteErrorKind("requests", "loading data failed", error, { data: String(query.queryKey[0]) }),
  }),
  mutationCache: new MutationCache({
    onError: (error) => noteErrorKind("requests", "saving a change failed", error),
  }),
  defaultOptions: {
    queries: {
      staleTime: 60_000,
    },
  },
});
