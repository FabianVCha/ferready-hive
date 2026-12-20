import { model } from "@medusajs/framework/utils";

// Only the server knows the native cart ID; the browser holds an opaque cookie.
export default model.define("cart_session", {
  id: model.id().primaryKey(),
  session_hash: model.text().unique(),
  cart_id: model.text().unique(),
  pending_items: model.json().nullable(),
});
