import { redirect } from "next/navigation";
import { storefrontCartPath } from "@/lib/commerce-pilot";

export default function CommercialCartRedirect() {
  redirect(storefrontCartPath);
}
