/** Asks a provider which models it has, for the form that adds one. */

import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { ModelDiscoverySchema } from "@/lib/model-config/schema";
import { isProviderConfigurationError } from "@/lib/providers/server/errors";
import {
  catalogCapabilitiesFor,
  catalogContextWindowFor,
  catalogImagePricingFor,
  catalogPricingFor,
} from "@/lib/providers/server/model-catalog";
import { discoverProviderModels } from "@/lib/providers/server/registry";

/**
 * Lists the models of a connection that is being set up.
 *
 * Only administrators may ask (401, 403), because the request makes the server
 * contact an address of their choice. The body holds the connection and the
 * kind of model (400 if it doesn't fit). Each model that the provider names is
 * completed with what the catalog knows about it: context size, abilities and
 * prices. Unknown ones are left out, so that the form doesn't take them for
 * zero.
 *
 * A failure is noted in the log with the provider's id, without the message,
 * unless that is known to be harmless or the administrator chose full error
 * messages, because it can repeat what the provider sent. The person gets the
 * message: as 400 when the settings are wrong and as 502 when the provider is
 * the problem.
 *
 * @param req - The request with the connection as JSON.
 * @returns 200 with `{ models }`, and with `baseUrl` when the provider was
 *   found at a slightly different address; or one of the errors above.
 */
export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session)
    return new Response("Unauthorized", { status: 401 });
  if (session.user.role !== "admin") {
    return new Response("Forbidden", { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ModelDiscoverySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  try {
    const { modelType, ...connection } = parsed.data;
    const discovery = await discoverProviderModels(connection, { modelType });
    const models = discovery.models.map((model) => {
      const catalogContextWindow = catalogContextWindowFor(
        parsed.data.providerId,
        model.id,
      );
      const catalogCapabilities = catalogCapabilitiesFor(
        parsed.data.providerId,
        model.id,
      );
      const catalogPricing =
        modelType === "image"
          ? catalogImagePricingFor(parsed.data.providerId, model.id)
          : catalogPricingFor(parsed.data.providerId, model.id);
      return {
        ...model,
        ...(catalogContextWindow === undefined
          ? {}
          : { catalogContextWindow }),
        ...(catalogCapabilities === undefined
          ? {}
          : { catalogCapabilities }),
        ...(catalogPricing === undefined ? {} : { catalogPricing }),
      };
    });
    return Response.json({
      models,
      ...(discovery.baseUrl ? { baseUrl: discovery.baseUrl } : {}),
    });
  } catch (err) {
    noteErrorKind("models", "listing a provider's models failed", err, {
      providerId: parsed.data.providerId,
    });
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: msg },
      { status: isProviderConfigurationError(err) ? 400 : 502 },
    );
  }
}
