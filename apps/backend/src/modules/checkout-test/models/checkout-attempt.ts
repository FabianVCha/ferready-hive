import { model } from "@medusajs/framework/utils";
export default model.define("checkout_test_attempt", {
  id: model.id().primaryKey(),
  owner_hash: model.text(),
  key_hash: model.text(),
  payload_hash: model.text(),
  status: model.text(),
  cart_id: model.text().nullable(),
  session_id: model.text().nullable(),
  payment_id: model.text().nullable(),
  approved_payment_id: model.text().nullable(),
  redirect_url: model.text().nullable(),
  summary: model.json().nullable(),
  receipt: model.json().nullable(),
  preference_sent: model.boolean().default(false),
  provider_dispatched: model.boolean().default(false),
}).indexes([{ on: ["owner_hash", "key_hash"], unique: true }]);
