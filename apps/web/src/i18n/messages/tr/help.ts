import type { HelpKey } from "../en/help";

export const help = {
	"help.description":
		"Projektor çevresinde kullanılan terimler için hızlı bir başvuru — bu tür bir ekip planlama aracına yeniyseniz yararlı olur.",
	"help.glossary.about": "{term} hakkında",
	"help.glossary.definitionLabel": "{term} tanımı",
	"help.glossary.epic.definition":
		"Birkaç daha küçük, ilişkili işe ayrılmış büyük bir çalışma bütünü.",
	"help.glossary.epic.label": "Epik",
	"help.glossary.groups.definition": "Aynı proje erişim izinlerini paylaşan üye takımları.",
	"help.glossary.groups.label": "Gruplar",
	"help.glossary.sprint.definition":
		"Bir grup işi birlikte planlamak ve izlemek için kullanılan sabit bir zaman aralığı (genellikle 1-2 hafta).",
	"help.glossary.sprint.label": "Sprint",
	"help.glossary.tokens.definition":
		"Harici araçların veya yapay zekâ ajanlarının sizin adınıza işlem yapmasını sağlayan API anahtarları.",
	"help.glossary.tokens.label": "Token'lar",
	"help.heading": "Yardım",
	"help.keyConcepts": "Temel kavramlar",
	"help.quickCapture.afterButton": "düğmesini kullanın veya",
	"help.quickCapture.afterEnter":
		" tuşuna basın. Alan veya düzenleyicide yazarken kısayol çalışmaz.",
	"help.quickCapture.afterMacShortcut": "Mac'te). Bir başlık yazıp",
	"help.quickCapture.beforeButton":
		"Sayfadan ayrılmadan bir düşünceyi kaydetmek için üst çubuktaki",
	"help.term.comments.definition":
		"Bir işe eklenen tartışma ve güncellemeler — bir ajan veya ekip arkadaşının işi kontrol edilmeye hazır olduğunda bıraktığı tamamlama raporu dahil.",
	"help.term.comments.label": "Yorumlar",
	"help.term.epic.definition": "Birkaç daha küçük, ilişkili işe ayrılmış büyük bir çalışma bütünü.",
	"help.term.epic.label": "Epik",
	"help.term.groups.definition": "Aynı proje erişim izinlerini paylaşan üye takımları.",
	"help.term.groups.label": "Gruplar",
	"help.term.issue.definition":
		"Tek bir iş parçası — düzeltilecek bir hata, yapılacak bir özellik, tamamlanacak bir görev. Diğer her şeyin etrafında düzenlendiği temel birim.",
	"help.term.issue.label": "İş",
	"help.term.priority.definition":
		"Bir işin ne kadar acil olduğu: Acil, Yüksek, Orta, Düşük veya Yok.",
	"help.term.priority.label": "Öncelik",
	"help.term.project.definition":
		"Adlandırılmış bir çalışma bütünü (ör. “Web Sitesi Yenileme”). Her iş bir projenin içinde yaşar.",
	"help.term.project.label": "Proje",
	"help.term.sprint.definition":
		"Bir grup işi birlikte planlamak ve izlemek için kullanılan sabit bir zaman aralığı (genellikle 1–2 hafta).",
	"help.term.sprint.label": "Sprint",
	"help.term.status.definition":
		"Bir işin yaşamındaki yeri: Backlog (Birikim; başlanmadı) → Todo (Yapılacak; başlamaya hazır) → In Progress (Devam ediyor; üzerinde çalışılıyor) → In Review (İncelemede; bitti, kontrol ediliyor) → Done (Tamamlandı).",
	"help.term.status.label": "Durum",
	"help.term.tokens.definition":
		"Harici araçların veya yapay zekâ ajanlarının sizin adınıza işlem yapmasını sağlayan API anahtarları.",
	"help.term.tokens.label": "Token'lar",
	"help.workflow": "Tipik iş akışı",
	"help.workflow.step1": "Birisi yapılacak işi anlatan bir iş oluşturur.",
	"help.workflow.step2":
		"İşler başlamaya hazır olduklarında değerlendirilir ve Backlog'dan taşınır.",
	"help.workflow.step3":
		"Birisi — ya da bir yapay zekâ ajanı — işi alır ve üzerinde çalışır (In Progress — Devam ediyor).",
	"help.workflow.step4": "İş tamamlandığında kontrol için In Review (İncelemede) durumuna taşınır.",
	"help.workflow.step5": "Kabul edildiğinde Done (Tamamlandı) olarak işaretlenir.",
} satisfies Partial<Record<HelpKey, string>>;
