/**
 * Public JSON API routes
 *
 * Exposes listing listing, details, availability, and booking
 * with the same data and validation as the web UI.
 * The route handlers and helpers live in single-purpose modules beside this
 * one. This file only wires them into the route map.
 */

import { handleBook } from "#features/api/booking.ts";
import { handleOptions } from "#features/api/cors.ts";
import {
  handleCheckAvailability,
  handleGetListing,
  handleListListings,
} from "#features/api/listings.ts";
import { handleBookPackage, handleGetPackage } from "#features/api/packages.ts";
import {
  handleGetCategory,
  handleListCategories,
} from "#features/categories/public-api.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";

/** The handlers each public API path serves. */
const endpoints = {
  "GET /api/categories": handleListCategories,
  "GET /api/categories/:slug": handleGetCategory,
  "GET /api/listings": handleListListings,
  "GET /api/listings/:slug": handleGetListing,
  "GET /api/listings/:slug/availability": handleCheckAvailability,
  "GET /api/packages/:slug": handleGetPackage,
  "POST /api/listings/:slug/book": handleBook,
  "POST /api/packages/:slug/book": handleBookPackage,
} as const;

/** The CORS preflight route for every path the API serves. */
const preflightRoutes = Object.fromEntries(
  Object.keys(endpoints).map((key) => [
    `OPTIONS ${key.slice(key.indexOf(" ") + 1)}`,
    handleOptions,
  ]),
);

export const apiRoutes = defineRoutes({ ...endpoints, ...preflightRoutes });

export const routeApi = createRouter(apiRoutes);
