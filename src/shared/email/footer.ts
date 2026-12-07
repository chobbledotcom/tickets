// effects: pure
import { escapeHtml } from "#jsx/escape-html.ts";
import { promotionLink } from "#shared/promotion.ts";

type EmailParts = { html: string; text: string };

// A custom template can supply a full HTML document.
const DOCUMENT_END =
  /<\/(?:body|html)\s*>(?=(?:\s|<!--(?:(?!-->).)*-->|<\/html\s*>)*$)/is;

export const appendEmailHtml = (html: string, content: string): string => {
  const end = html.search(DOCUMENT_END);
  return end < 0
    ? `${html}\n${content}`
    : `${html.slice(0, end)}\n${content}\n${html.slice(end)}`;
};

export const withPromotionFooter = <Message extends EmailParts>(
  message: Message,
  promoted: boolean,
): Message => {
  if (!promoted) return message;
  const { href, label } = promotionLink();
  const footer = `<p style="margin:24px 0 0;font-size:13px;line-height:1.4"><a href="${href}">${escapeHtml(label)}</a></p>`;
  return {
    ...message,
    html: appendEmailHtml(message.html, footer),
    text: `${message.text}\n\n${label}: ${href}`,
  };
};

export const postmarkTrackLinks = (promoted: boolean): "None" | undefined =>
  promoted ? "None" : undefined;

const SENDGRID_NO_LINK_TRACKING = {
  click_tracking: { enable: false, enable_text: false },
  ganalytics: { enable: false },
};

export const sendGridTrackingSettings = (promoted: boolean) =>
  promoted ? SENDGRID_NO_LINK_TRACKING : undefined;
