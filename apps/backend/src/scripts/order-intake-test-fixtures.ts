import type { ExecArgs } from "@medusajs/framework/types";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import { createProductsWorkflow } from "@medusajs/medusa/core-flows";

// Only called by the disposable PostgreSQL harness.
export default async function createFixtures({ container }: ExecArgs) {
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (database.hostname !== "127.0.0.1" || database.pathname !== "/order_intake_test") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Expected the isolated order intake test database");
  }
  const channels = await container.resolve(Modules.SALES_CHANNEL).createSalesChannels([
    { name: "Order intake fixture A" }, { name: "Order intake fixture B" },
  ]);
  const { result: [product] } = await createProductsWorkflow(container).run({
    input: {
      products: [{
        title: "Fixture product", handle: "order-intake-test", sales_channels: [{ id: channels[0].id }],
        options: [{ title: "Size", values: ["Test"] }],
        variants: [{ title: "Test", options: { Size: "Test" }, manage_inventory: false }],
      }],
    },
  });
  const users = await container.resolve(Modules.USER).listUsers({
    email: ["operator@example.test", "reader@example.test", "other@example.test"],
  });
  console.log(`ORDER_TEST_FIXTURES=${JSON.stringify({
    a: channels[0].id, b: channels[1].id, product: product.id,
    users: Object.fromEntries(users.map(({ id, email }) => [email.split("@")[0], id])),
  })}`);
}
