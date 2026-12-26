import type { AccessRequestsKey } from "../en/accessRequests";

export const accessRequests = {
	"accessRequests.errors.alreadyMember": "Bu çalışma alanının zaten bir üyesisiniz.",
	"accessRequests.errors.alreadyPending": "Bu çalışma alanı için zaten bekleyen bir isteğiniz var.",
	"accessRequests.errors.conflict": "Bu istek çalışma alanının mevcut durumuyla çakışıyor.",
	"accessRequests.errors.forbiddenRequester":
		"Bu oturumdan bu çalışma alanına erişim isteyemezsiniz.",
	"accessRequests.errors.notFound":
		'"{workspaceSlug}" için çalışma alanı bulunamadı. Slug’ı kontrol edip yeniden deneyin.',
	"accessRequests.errors.rejectedCooldown":
		"Bu çalışma alanı isteğinizi yakın zamanda reddetti. {date} tarihinden sonra yeniden erişim isteyebilirsiniz.",
	"accessRequests.errors.reviewFailed": "İşlem başarısız oldu.",
	"accessRequests.errors.reviewFailedStatus": "İşlem başarısız oldu ({status}).",
	"accessRequests.errors.reviewForbidden":
		"Erişim isteklerini yalnızca çalışma alanı sahipleri ve yöneticileri inceleyebilir.",
	"accessRequests.errors.reviewNotFound": "Bu erişim isteği artık yok.",
	"accessRequests.errors.sendFailed": "İstek gönderilemedi.",
	"accessRequests.errors.sendFailedStatus": "İstek gönderilemedi ({status}).",
	"accessRequests.form.description":
		"Çalışma alanı slug’ını (URL’sindeki kısa ad) ve sahip veya yönetici için isteğe bağlı bir not girin. İstek göndermek erişim vermez; bir sahip veya yöneticinin onaylaması gerekir.",
	"accessRequests.form.heading": "Bir çalışma alanına katılma isteği gönderin",
	"accessRequests.form.messageHelp":
		"İsteğe bağlı — kısa bir gerekçe sahip veya yöneticinin karar vermesine yardımcı olur.",
	"accessRequests.form.messageLabel": "Sahip veya yönetici için not (isteğe bağlı)",
	"accessRequests.form.messagePlaceholder":
		"Neden erişime ihtiyacınız olduğunu sahip veya yöneticiye anlatın",
	"accessRequests.form.slugHelp": "Çalışma alanı URL’sindeki kısa ad, örneğin projektor.",
	"accessRequests.form.slugInvalid": "2–50 küçük harf, sayı veya tire kullanın.",
	"accessRequests.form.slugLabel": "Çalışma alanı slug’ı",
	"accessRequests.form.slugPlaceholder": "projektor",
	"accessRequests.form.slugRequired": "Çalışma alanı slug’ını girin.",
	"accessRequests.form.submit": "Erişim isteyin",
	"accessRequests.form.submitting": "İstek gönderiliyor…",
	"accessRequests.home.loadError": "Çalışma alanlarınız yüklenemedi: {error}",
	"accessRequests.home.loading": "Çalışma alanlarınız yükleniyor…",
	"accessRequests.home.requestDescription":
		"Oturum açtınız ancak henüz bu çalışma alanının üyesi değilsiniz. Sizi eklemesi için bir sahip veya yöneticiden isteyin.",
	"accessRequests.home.requestTitle": "Çalışma alanı erişimi isteyin",
	"accessRequests.home.tryAgain": "Yeniden deneyin",
	"accessRequests.nav.label":
		"{count, plural, one {# bekleyen erişim isteği — incele} other {# bekleyen erişim isteği — incele}}",
	"accessRequests.notice.alreadyHandled": "Bu istek zaten işlenmiş. Liste yenilendi.",
	"accessRequests.notice.approved": "{name} adlı kişi {role} olarak onaylandı.",
	"accessRequests.notice.approvedWithGroups":
		"{name} adlı kişi {role} olarak onaylandı ve {count, plural, one {# gruba} other {# gruba}} eklendi.",
	"accessRequests.notice.rejected": "{name} adlı kişinin isteği reddedildi.",
	"accessRequests.panel.addToGroup": "{name} adlı kişiyi {group} grubuna ekle",
	"accessRequests.panel.approve": "Onayla",
	"accessRequests.panel.approveFor": "{name} adlı kişiyi onayla",
	"accessRequests.panel.approving": "Onaylanıyor…",
	"accessRequests.panel.description":
		"Bu çalışma alanına katılmak isteyen kişiler. Onaylamak onları çalışma alanına ekler; reddetmek yeniden istemeleri için 24 saatlik bir bekleme başlatır.",
	"accessRequests.panel.emptyDescription":
		"Birisi bu çalışma alanına katılmak istediğinde isteği burada görünür.",
	"accessRequests.panel.emptyTitle": "Bekleyen erişim isteği yok.",
	"accessRequests.panel.groupsOptional": "Gruplar (isteğe bağlı)",
	"accessRequests.panel.heading": "Bekleyen erişim istekleri",
	"accessRequests.panel.loadMore": "Daha fazla istek yükle",
	"accessRequests.panel.loadingMore": "Yükleniyor…",
	"accessRequests.panel.noGroupHint":
		"Grup seçmemek serbesttir: kişi çalışma alanına katılır ancak bir gruba eklenene veya doğrudan erişim verilene kadar hiçbir projeyi görmez.",
	"accessRequests.panel.noGroups": "Bu çalışma alanında henüz grup yok.",
	"accessRequests.panel.noteHeading": "İstekte bulunanın notu",
	"accessRequests.panel.pending": "{count} bekliyor",
	"accessRequests.panel.previouslyRemoved": "Daha önce kaldırıldı",
	"accessRequests.panel.reject": "Reddet",
	"accessRequests.panel.rejectConfirm": "İsteği reddet",
	"accessRequests.panel.rejectFor": "{name} adlı kişinin isteğini reddet",
	"accessRequests.panel.rejecting": "Reddediliyor…",
	"accessRequests.panel.rejectMessage":
		"{name} adlı kişi çalışma alanına eklenmeyecek ve yeniden erişim istemek için 24 saat beklemesi gerekecek.",
	"accessRequests.panel.rejectTitle": "Bu erişim isteği reddedilsin mi?",
	"accessRequests.panel.removedOn": "Bu çalışma alanından kaldırıldığı tarih",
	"accessRequests.panel.requested": "İstendi",
	"accessRequests.panel.role": "Rol",
	"accessRequests.panel.roleFor": "{name} için rol",
	"accessRequests.pending.already":
		"{workspace} çalışma alanına katılmak için zaten istekte bulundunuz. Erişebilmeniz için bir çalışma alanı sahibi veya yöneticisinin onaylaması gerekiyor.",
	"accessRequests.pending.alreadyTitle": "Erişim isteği zaten bekliyor",
	"accessRequests.pending.note": "Notunuz: {message}",
	"accessRequests.pending.pending":
		"{workspace} çalışma alanına katılma isteğiniz bekliyor. Erişebilmeniz için bir çalışma alanı sahibi veya yöneticisinin onaylaması gerekiyor.",
	"accessRequests.pending.requestAnother": "Farklı bir çalışma alanı isteyin",
	"accessRequests.pending.sentAt": "{date} tarihinde gönderildi.",
	"accessRequests.pending.sentTitle": "Erişim isteği gönderildi",
} satisfies Partial<Record<AccessRequestsKey, string>>;
