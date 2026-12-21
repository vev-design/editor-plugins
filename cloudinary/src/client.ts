import { SearchResponse } from "./types";

const API_BASE = "https://api.cloudinary.com/v1_1";

/** Cloudinary's own words for a refused key, turned into what to fix. */
export const RESTRICTED_KEY_MESSAGE =
  "This Cloudinary API key is not allowed to read assets. In Cloudinary, go to " +
  "Settings > API Keys and use the main key, or give this key Admin API read access.";

export class CloudinaryQuotaError extends Error {}

export class Client {
  cloud: string;
  private authorization: string;

  constructor(cloud: string, key: string, secret: string) {
    this.cloud = (cloud ?? "").trim();
    // A header, not `https://key:secret@host`: the Fetch standard forbids
    // credentials in a request URL, and runtimes that follow it (Cloudflare
    // Workers, Node) refuse such a request. A header also keeps the secret out
    // of any log that prints a URL.
    this.authorization = `Basic ${btoa(`${(key ?? "").trim()}:${(secret ?? "").trim()}`)}`;
  }

  /** One call to the Search API. Throws with a message a person can act on. */
  async search(body: Record<string, unknown>): Promise<SearchResponse> {
    return (await this.call("/resources/search", {
      method: "POST",
      body: JSON.stringify(body),
    })) as SearchResponse;
  }

  async searchAssets(
    query: string,
    resourceType?: "IMAGE" | "VIDEO" | "OTHER",
    filter?: Record<string, string>
  ): Promise<SearchResponse> {
    let expression = query;

    if (resourceType) {
      if (resourceType != "OTHER") {
        expression = `resource_type:${resourceType.toLowerCase()}`;
      } else {
        expression = `resource_type:raw`;
      }

      if (query && query !== "") {
        expression += ` AND ${query}`;
      }
    }

    if (filter && Object.keys(filter).length > 0) {
      const filterExpression =
        expression !== null && expression !== "" ? [expression] : [];

      Object.keys(filter).forEach((key) => {
        filterExpression.push(`${key}=${filter[key]}`);
      });
      expression = filterExpression.join(" AND ");
    }

    return this.search({
      expression,
      sort_by: [{ score: "desc" }],
      max_results: 50,
    });
  }

  async getTags(resourceTypes: string[] = ["image", "video", "raw"]) {
    const tags = await Promise.all(
      resourceTypes.map(async (resourceType) => {
        const body = (await this.call(`/tags/${resourceType}?max_results=500`, {
          method: "GET",
        })) as { tags?: string[] };
        return body?.tags ?? [];
      })
    );

    return tags.flatMap((value) => value);
  }

  /** The paths of a folder's direct subfolders; "" is the root. */
  async subfolders(parent: string): Promise<string[]> {
    const path = parent
      ? `/folders/${parent.split("/").map(encodeURIComponent).join("/")}?max_results=500`
      : "/folders?max_results=500";
    const body = (await this.call(path, { method: "GET" })) as {
      folders?: { path?: string }[];
    } | null;
    return (body?.folders ?? []).map((f) => f.path ?? "").filter(Boolean);
  }

  private async call(path: string, init: RequestInit): Promise<unknown> {
    if (!this.cloud) throw new Error("The Cloudinary cloud name is missing.");
    const response = await fetch(`${API_BASE}/${this.cloud}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: this.authorization,
      },
    });

    if (response.status === 420 || response.status === 429) {
      throw new CloudinaryQuotaError(
        "Cloudinary's hourly API limit is reached. The next sync continues where this one stopped."
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(refusalMessage(await errorMessage(response), this.cloud));
    }
    if (!response.ok) {
      const said = await errorMessage(response);
      throw new Error(`Cloudinary answered ${response.status}${said ? `: ${said}` : ""}`);
    }
    return response.json().catch(() => null);
  }
}

/** Cloudinary's `{ error: { message } }`, the raw body, or nothing. Never throws:
 *  it runs while a failure is already being reported. */
async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return "";
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string };
    const message =
      typeof parsed.error === "string" ? parsed.error : parsed.error?.message ?? "";
    if (message) return message.slice(0, 200);
  } catch {
    // Not JSON: an edge page. The raw text is still better than nothing.
  }
  return text.slice(0, 200);
}

/** Which of the three values to fix. `cloud_name mismatch` means the key and
 *  secret are fine and belong to another cloud. */
export function refusalMessage(vendorMessage: string, cloudName: string): string {
  const said = vendorMessage.toLowerCase();
  if (said.includes("missing permissions") || said.includes("actions=")) {
    return RESTRICTED_KEY_MESSAGE;
  }
  if (said.includes("cloud_name") || said.includes("cloud name")) {
    return `Cloudinary says the API key and secret are not for the cloud "${cloudName}". Check the cloud name.`;
  }
  if (said.includes("api_secret") || said.includes("api secret")) {
    return "Cloudinary says the API secret does not match the API key.";
  }
  if (said.includes("api_key") || said.includes("api key")) {
    return "Cloudinary does not recognise this API key.";
  }
  return `Cloudinary refused these credentials${vendorMessage ? ` ("${vendorMessage}")` : ""}.`;
}
