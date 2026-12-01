import { Module } from "@medusajs/framework/utils";

// Persistence uses the framework's shared PostgreSQL connection; this module
// registers the schema migration without exposing generated CRUD operations.
class OrderIntakeModuleService {}

export default Module("orderIntake", { service: OrderIntakeModuleService });
