/**
 * Ticket generation: QR codes, SVG tickets, and Apple Wallet passes.
 *
 * - **QR codes** — SVG or PNG QR codes for check-in URLs
 * - **Tickets** — an SVG ticket file for the attachment, and a QR PNG for the
 *   email body
 * - **Apple Wallet** — `.pkpass` file generation with PKCS#7 signing
 *
 * @module
 */

export * from "#shared/apple-wallet/index.ts";
export * from "#shared/qr/index.ts";
export * from "#shared/tickets/svg.ts";
export * from "#shared/tickets/url.ts";
export * from "#shared/wallets/icons.ts";
