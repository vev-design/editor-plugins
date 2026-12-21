// The Cloudinary plugin, without the Vev registration. Every plugin.ts exports
// `plugin` under that name, so a host can load any of them the same way.
//
// `cloudinary.ts` registers this with the Vev editor. Kopla imports this file
// directly and runs `handler` in its own Worker, so nothing here may import
// `@vev/react` (it pulls React into the bundle). Type imports are fine.

import type { EditorPluginKv } from "@vev/utils";
import { getSyncFilters, getSyncRoute } from "shared";
import type { SyncFilterChoices, SyncIds, SyncListPage, SyncVerify } from "shared";
import { Client } from "./client";
import {
  BaseProjectAsset,
  ProjectAsset,
  ProjectImageAsset,
  ProjectVideoAsset,
} from "./vev-types";
import { Resource } from "./types";
import { getPropertiesFromRequest, getSettings, getSettingsPath } from "./settings";
import { getMetaFields, MetaFields } from "./metaFields";
import { createThumbnail } from "./transforms";
import { listChanged, listFilters, listIds, verify } from "./sync";

function getMimeType(resource: Resource): string {
  if (resource.resource_type !== "raw") {
    return `${resource.resource_type}/${resource.format}`;
  } else {
    return `application/${resource.format}`;
  }
}

function mapAssetToVevAsset(
  resources: Resource[] = [],
  selfHostAssets?: boolean
): ProjectAsset[] {
  return resources.map((resource) => {
    switch (resource.resource_type) {
      case "image":
        return {
          key: resource.asset_id,
          url: resource.secure_url,
          filename: resource.filename,
          mimeType: getMimeType(resource),
          dimension: { width: resource.width, height: resource.height },
          selfHosted: !!selfHostAssets,
          thumb: createThumbnail(resource.secure_url, 'IMAGE'),
        } as ProjectImageAsset;
      case "video":
        return {
          key: resource.asset_id,
          url: resource.secure_url,
          filename: resource.filename,
          mimeType: getMimeType(resource),
          duration: resource.duration,
          dimension: { width: resource.width, height: resource.height },
          videoSample: createThumbnail(resource.secure_url, 'VIDEO'),
          videoThumbnail: createThumbnail(resource.secure_url, 'VIDEO_THUMB'),
          selfHosted: !!selfHostAssets,
        } as ProjectVideoAsset;
      case "raw":
        return {
          key: resource.asset_id,
          url: resource.secure_url,
          filename: resource.filename,
          mimeType: getMimeType(resource),
          selfHosted: !!selfHostAssets,
        } as BaseProjectAsset;
    }
  });
}

export async function handler(
  request: Request,
  env: Record<string, string>,
  _kv?: EditorPluginKv
): Promise<ProjectAsset[] | MetaFields | SyncListPage | SyncIds | SyncVerify | SyncFilterChoices> {
  const client = new Client(env.CLOUD_NAME, env.KEY, env.SECRET);

  // The sync routes. Only a host that keeps its own copy of the catalog
  // (Kopla) calls them; the Vev editor never does.
  const syncRoute = getSyncRoute(request.url);
  if (syncRoute) {
    const filters = await getSyncFilters(request);
    if (syncRoute === "list") {
      return listChanged(client, new URL(request.url).searchParams.get("cursor"), filters);
    }
    if (syncRoute === "ids") return listIds(client, filters);
    if (syncRoute === "filters") return listFilters(client);
    return verify(client, filters);
  }

  const requestProperties = await getPropertiesFromRequest(request);
  const search = new URL(request.url).searchParams.get("search");

  const settingType = getSettingsPath(request.url);
  if (settingType === "meta_fields") {
    try {
      return await getMetaFields(client);
    } catch (error) {
      // The editor shows no tags, as before. The reason goes to the plugin logs.
      console.log("Cloudinary tags failed:", (error as Error).message);
      return { tags: [] };
    }
  } else if (settingType) {
    return getSettings(settingType);
  }

  try {
    const response = await client.searchAssets(
      search ?? "",
      requestProperties.assetType,
      requestProperties.filter
    );
    return mapAssetToVevAsset(response.resources, requestProperties.selfHostAssets);
  } catch (error) {
    // The editor's search has always shown an empty list on a refused call.
    console.log("Cloudinary search failed:", (error as Error).message);
    return [];
  }
}

export const plugin = {
  id: "cloudinaryassetsource",
  name: "Cloudinary",
  icon: "https://www.svgrepo.com/show/353566/cloudinary.svg",
  form: [
    { type: "string" as const, name: "CLOUD_NAME", title: "Cloud name" },
    { type: "string" as const, name: "KEY", title: "API key" },
    { type: "string" as const, name: "SECRET", title: "API secret" },
  ],
  handler,
  /** What a syncing host may ask. `cdn`: delivery URLs are public, so a host may
   *  point pages at them instead of copying. */
  sync: { list: true, ids: true, verify: true, filters: true, cdn: true },
};
