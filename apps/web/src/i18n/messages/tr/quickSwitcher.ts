import type { QuickSwitcherKey } from "../en/quickSwitcher";

export const quickSwitcher = {
	"quickSwitcher.dialog": "Sayfa ve iş ara",
	"quickSwitcher.failed": "Arama yapılamadı.",
	"quickSwitcher.failedIssues": "İşler aranamadı.",
	"quickSwitcher.failedPages": "Sayfalar aranamadı.",
	"quickSwitcher.hint":
		"Bir sayfa ya da iş başlığının bir kısmını veya PROJ-42 gibi bir iş numarasını yazın.",
	"quickSwitcher.issues": "İşler",
	"quickSwitcher.label": "Ara",
	"quickSwitcher.loadFailed": "Açılamadı. Sayfayı yeniden yükleyin.",
	"quickSwitcher.none": "Sonuç bulunamadı.",
	"quickSwitcher.offline": "Çevrimdışısınız. Arama için bağlantı gerekiyor.",
	"quickSwitcher.pages": "Sayfalar",
	"quickSwitcher.placeholder": "Başlık veya PROJ-42",
	"quickSwitcher.results": "{count, plural, one {# sonuç} other {# sonuç}}",
	"quickSwitcher.searching": "Aranıyor…",
	"quickSwitcher.shortcutTitle": "Ara ({shortcut})",
} satisfies Partial<Record<QuickSwitcherKey, string>>;
