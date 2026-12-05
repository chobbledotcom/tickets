// effects: pure
/**
 * Default Liquid email templates
 * These are the built-in templates used when the admin has not customised them.
 */

import { t } from "#i18n";
import type { EmailContent } from "#templates/email/shared.ts";
import type { EmailTemplateType } from "#types";

const tableHeaderRow = (): string =>
  `<tr style="border-bottom:1px solid #ddd"><th style="text-align:left;padding:8px">${t(
    "email.default.col_listing",
  )}</th><th style="padding:8px">${t(
    "email.default.col_qty",
  )}</th><th style="padding:8px">${t("email.default.col_price")}</th></tr>`;

const TABLE_ENTRY_ROWS =
  '{% for entry in entries %}<tr><td>{{ entry.listing.name }}{% if entry.attendee.date %} <small>({{ entry.attendee.date }})</small>{% endif %}</td><td style="text-align:center">{{ entry.attendee.quantity }}</td><td style="text-align:center">{% if entry.listing.is_paid %}{{ entry.attendee.price_paid | currency }}{% endif %}</td></tr>\n{% endfor %}';

const TEXT_ENTRY_LINES =
  '{% for entry in entries %}{{ entry.listing.name }}{% if entry.attendee.date %} ({{ entry.attendee.date }}){% endif %}: {{ entry.attendee.quantity }} {{ entry.attendee.quantity | pluralize: "ticket", "tickets" }}{% if entry.listing.is_paid %} — {{ entry.attendee.price_paid | currency }}{% endif %}\n{% endfor %}';

const amountOwedBlock = (open: string, close: string, tail: string): string =>
  `{% if amount_owed != "0" %}${open}${t(
    "email.default.amount_owed",
  )}${close} {{ amount_owed | currency }}${tail}\n{% endif %}`;

const confirmationTemplates = (): EmailContent => ({
  html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto">
<h2>${t("email.default.thanks")}</h2>
<p>${t("email.default.confirmed_for", { listing_names: "<strong>{{ listing_names }}</strong>" })}</p>
<table style="width:100%;border-collapse:collapse;margin:16px 0">
${tableHeaderRow()}
${TABLE_ENTRY_ROWS}</table>
{% for entry in entries %}{% for answer in entry.attendee.answers %}<p style="margin:4px 0">{{ answer.question }}: {{ answer.text }}</p>
{% endfor %}{% endfor %}${amountOwedBlock("<p><strong>", "</strong>", "</p>")}<p><a href="{{ ticket_url }}" style="display:inline-block;padding:12px 24px;background:#2563eb;color:#fff;text-decoration:none;border-radius:4px">${t(
    "email.default.view_tickets",
  )}</a></p>
<p style="color:#666;font-size:14px">${t("email.default.copy_link", { ticket_url: "{{ ticket_url }}" })}</p>
</div>`,
  subject: t("email.default.confirmation_subject", {
    listing_names: "{{ listing_names }}",
  }),
  text: `${t("email.default.thanks")}

${t("email.default.confirmed_for", { listing_names: "{{ listing_names }}" })}

${TEXT_ENTRY_LINES}{% for entry in entries %}{% for answer in entry.attendee.answers %}{{ answer.question }}: {{ answer.text }}
{% endfor %}{% endfor %}${amountOwedBlock("", "", "")}
${t("email.default.view_tickets")}: {{ ticket_url }}`,
});

const adminTemplates = (): EmailContent => ({
  html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto">
<h2>${t("email.default.new_registration")}</h2>
<ul style="list-style:none;padding:0">
<li>${t("email.default.label_name")} {{ attendee.name }}</li>
{% if attendee.email != "" %}<li>${t("email.default.label_email")} {{ attendee.email }}</li>{% endif %}
{% if attendee.phone != "" %}<li>${t("email.default.label_phone")} {{ attendee.phone }}</li>{% endif %}
{% if attendee.address != "" %}<li>${t("email.default.label_address")} {{ attendee.address }}</li>{% endif %}
{% if attendee.special_instructions != "" %}<li>${t("email.default.label_notes")} {{ attendee.special_instructions }}</li>{% endif %}
{% for entry in entries %}{% for answer in entry.attendee.answers %}<li>{{ answer.question }}{% unless answer.line_scoped %} ({{ entry.listing.name }}){% endunless %}: {{ answer.text }}</li>
{% endfor %}{% endfor %}</ul>
<table style="width:100%;border-collapse:collapse;margin:16px 0">
${tableHeaderRow()}
${TABLE_ENTRY_ROWS}</table>
${amountOwedBlock("<p><strong>", "</strong>", "</p>")}</div>`,
  subject: t("email.default.admin_subject", {
    attendee_name: "{{ attendee.name }}",
    listing_names: "{{ listing_names }}",
  }),
  text: `${t("email.default.new_registration")}

${t("email.default.label_name")} {{ attendee.name }}
{% if attendee.email != "" %}${t("email.default.label_email")} {{ attendee.email }}
{% endif %}{% if attendee.phone != "" %}${t("email.default.label_phone")} {{ attendee.phone }}
{% endif %}{% if attendee.address != "" %}${t("email.default.label_address")} {{ attendee.address }}
{% endif %}{% if attendee.special_instructions != "" %}${t("email.default.label_notes")} {{ attendee.special_instructions }}
{% endif %}{% for entry in entries %}{% for answer in entry.attendee.answers %}{{ answer.question }}{% unless answer.line_scoped %} ({{ entry.listing.name }}){% endunless %}: {{ answer.text }}
{% endfor %}{% endfor %}
${TEXT_ENTRY_LINES}${amountOwedBlock("", "", "")}`,
});

/** Build the default Liquid email templates for one template type. */
export const defaultEmailTemplate = (type: EmailTemplateType): EmailContent =>
  type === "admin" ? adminTemplates() : confirmationTemplates();
