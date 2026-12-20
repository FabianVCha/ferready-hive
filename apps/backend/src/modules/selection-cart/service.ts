import { MedusaService } from "@medusajs/framework/utils";
import SelectionLine from "./models/selection-line";
import CartSession from "./models/cart-session";

export default class SelectionCartService extends MedusaService({ SelectionLine, CartSession }) {}
