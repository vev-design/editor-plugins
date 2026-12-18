import { SearchResponse } from "./types";

export class Client {
  cloud: string;
  key: string;
  secret: string;
  cloudUrl: string;

  constructor(cloud: string, key: string, secret: string) {
    this.cloud = cloud;
    this.key = key;
    this.secret = secret;
    // No `https://key:secret@host`: Cloudflare Workers do not send credentials
    // written in a URL, and Cloudinary answers 401. `request` sends a header.
    this.cloudUrl = `https://api.cloudinary.com/v1_1/${this.cloud}`;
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

    if(filter && Object.keys(filter).length > 0) {
      const filterExpression =  expression !== null && expression !== '' ? [expression] : [];

      Object.keys(filter).forEach(key => {
        filterExpression.push(`${key}=${filter[key]}`)
      });
      expression = filterExpression.join(' AND ');
    }

    const body = {
      expression,
      sort_by: [{ score: "desc" }],
      max_results: 50,
    };

    return this.request("/resources/search", {
      body: JSON.stringify(body),
      method: "POST",
    });
  }

  async getTags() {
    const tags = await Promise.all(
      ["image", "video", "raw"].map(async (resourceType) => {
        const response = await this.request(`/tags/${resourceType}`, { method: "GET" });
        return (response.tags ?? []) as string[];
      })
    );

    return tags.flatMap((value) => value);
  }

  /** One Cloudinary call. Throws with Cloudinary's own message on a refusal. */
  private async request(path: string, init: RequestInit): Promise<any> {
    const response = await fetch(`${this.cloudUrl}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Basic ${btoa(`${this.key}:${this.secret}`)}`,
      },
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = text;
      try {
        message = JSON.parse(text)?.error?.message ?? text;
      } catch {
        // Not JSON. Keep the raw text.
      }
      throw new Error(`Cloudinary answered ${response.status}: ${message.slice(0, 200)}`);
    }

    return response.json();
  }
}
