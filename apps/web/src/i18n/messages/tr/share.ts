import type { ShareKey } from "../en/share";

export const share = {
	"share.assignedTo": "Atanan: {name}",
	"share.banner": "Paylaşılan görünüm · Bitiş: {date}",
	"share.created": "Oluşturulma: {date}",
	"share.documentTitle": "{title} — {brand}",
	"share.error.genericBody": "Paylaşılan iş yüklenemedi. Lütfen daha sonra tekrar deneyin.",
	"share.error.genericTitle": "Bir şeyler ters gitti",
	"share.error.notFoundBody":
		"Bu paylaşım bağlantısının süresi dolmuş olabilir (bağlantılar 3 gün geçerlidir) veya URL yanlış.",
	"share.error.notFoundTitle": "Bağlantı bulunamadı veya süresi dolmuş",
	"share.fields": "Alanlar",
	"share.goHome": "Projektor'e git",
	"share.invalidLink": "Geçersiz paylaşım bağlantısı.",
	"share.meta.description": "{brand} üzerinden paylaşıldı.",
	"share.noDescription": "Açıklama yok.",
	"share.pageTitle": "Paylaşıldı — {brand}",
	"share.signInToCollaborate": "Birlikte çalışmak için giriş yapın",
	"share.updated": "Güncellenme: {date}",
	"share.wikiEmpty": "Bu sayfa boş.",
} satisfies Partial<Record<ShareKey, string>>;
