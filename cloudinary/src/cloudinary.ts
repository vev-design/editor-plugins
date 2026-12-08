import { registerVevPlugin } from "@vev/react";
import { EditorPluginType } from "@vev/utils";
import { handler, plugin } from "./plugin";

// The sync routes return shapes Vev's types do not list. The editor never calls
// those routes, so the handler is typed as the editor sees it.
type VevHandler = Parameters<typeof registerVevPlugin>[0]["handler"];

// The Vev CLI reads `id` and `type` from this call's source text, so both stay
// literals here. Everything else lives in `plugin.ts`, which Kopla imports.
registerVevPlugin({
  id: "cloudinaryassetsource",
  type: EditorPluginType.ASSET_SOURCE,
  name: plugin.name,
  icon: plugin.icon,
  form: plugin.form,
  handler: handler as unknown as VevHandler,
});

export default handler;
