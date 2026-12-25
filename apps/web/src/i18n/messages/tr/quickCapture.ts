import type { QuickCaptureKey } from "../en/quickCapture";

export const quickCapture = {
	"quickCapture.addDetails": "Ayrıntı ekle",
	"quickCapture.field.project": "Proje",
	"quickCapture.field.title": "Başlık",
	"quickCapture.label": "Hızlı yakalama",
	"quickCapture.loadFailed": "Açılamadı. Sayfayı yeniden yükleyin.",
	"quickCapture.offline": "Kaydedilmedi: çevrimdışısınız. Başlığınız korunuyor.",
	"quickCapture.placeholder": "Aklınızda ne var?",
	"quickCapture.saveFailed": "Kaydedilmedi ({error}). Başlığınız korunuyor.",
	"quickCapture.saved": "Kaydedildi",
	"quickCapture.shortcutTitle": "Hızlı yakalama ({shortcut})",
} satisfies Partial<Record<QuickCaptureKey, string>>;
