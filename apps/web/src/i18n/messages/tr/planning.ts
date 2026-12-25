import type { PlanningKey } from "../en/planning";

export const planning = {
	"planning.charts.noAgingWip": "Şu anda devam eden veya incelemede olan iş yok",
	"planning.charts.noArrivals": "Henüz gelen veya tamamlanan iş yok",
	"planning.charts.noBugData":
		'İzlenmiyor — bu çalışma alanında "bug" anahtarlı bir görev türü yok',
	"planning.charts.noCompletedIssues": "Henüz tamamlanmış iş yok",
	"planning.charts.noIssuesInWindow": "Bu aralıkta henüz iş yok",
	"planning.charts.noReviewLatency": "Henüz inceleme gecikmesi verisi yok",
	"planning.charts.noWip": "Henüz WIP verisi yok",
	"planning.charts.series.ageSinceClaim": "Sahiplenmeden bu yana yaş",
	"planning.charts.series.backlogTodo": "Birikim/yapılacak",
	"planning.charts.series.bugShare": "Hata payı",
	"planning.charts.series.completed": "Tamamlanan",
	"planning.charts.series.created": "Oluşturulan",
	"planning.charts.series.done": "Tamamlandı",
	"planning.charts.series.inProgress": "Devam ediyor",
	"planning.charts.series.inReview": "İncelemede",
	"planning.charts.series.issuesCompleted": "Tamamlanan işler",
	"planning.charts.series.net": "Net (oluşturulan − tamamlanan)",
	"planning.charts.series.p50CycleTime": "p50 döngü süresi",
	"planning.charts.series.p90CycleTime": "p90 döngü süresi",
	"planning.charts.series.reviewLatencyP50": "İnceleme gecikmesi (p50)",
	"planning.charts.series.wip": "WIP",
	"planning.charts.tooltip.completed": "{value} tamamlandı",
	"planning.charts.tooltip.inProgress": "{value} devam ediyor",
	"planning.codeHeatmap.allFiles": "Tüm dosyalar",
	"planning.codeHeatmap.caption.claims":
		"Dizinler, orada dosya sahiplenen farklı iş sayısına göre boyutlandırılır — incelemek için bir satıra tıklayın",
	"planning.codeHeatmap.caption.contention":
		"Dizinler, sahiplenmesi orada reddedilen veya geçersiz kılınan farklı iş sayısına göre boyutlandırılır — incelemek için bir satıra tıklayın",
	"planning.codeHeatmap.drillDown": "{path} altındaki dosyaları gör",
	"planning.codeHeatmap.emptyClaimsAfter":
		" verisinden beslenir — ajanlar bu projede işler üzerinde çalışırken dosya sahiplendikçe dolar.",
	"planning.codeHeatmap.emptyClaimsBefore": "Bu görünüm ",
	"planning.codeHeatmap.emptyClaimsTitle": "Bu aralıkta henüz dosya sahiplenmesi yok",
	"planning.codeHeatmap.emptyContention": "Bu aralıkta sahiplenme çakışması yok",
	"planning.codeHeatmap.emptyContentionNote":
		"Ajanlar aynı dosyalar için sıraya girmiyor — bu, filo paralelliği için sağlıklı bir işaret.",
	"planning.codeHeatmap.mode.claims": "Sahiplenme hacmi",
	"planning.codeHeatmap.mode.contention": "Çakışma",
	"planning.epics.createDialogLabel": "Yeni epik oluştur",
	"planning.epics.createFailed": "Epik oluşturulamadı: {error}",
	"planning.epics.createSubmit": "Epik Oluştur",
	"planning.epics.creating": "Oluşturuluyor…",
	"planning.epics.empty": "Henüz epik yok",
	"planning.epics.emptyDescription":
		"Epikler ilgili işleri daha büyük bir hedef altında toplar; böylece ilerlemeyi tek bakışta izleyebilirsiniz. “Yeni epik” ile bir tane oluşturun.",
	"planning.epics.emptyFiltered": "Etkin filtrelerle eşleşen epik yok.",
	"planning.epics.field.children": "Alt işler",
	"planning.epics.field.priority": "Öncelik",
	"planning.epics.field.project": "Proje",
	"planning.epics.field.status": "Durum",
	"planning.epics.field.title": "Başlık",
	"planning.epics.new": "Yeni epik",
	"planning.epics.rollup":
		"{done, number, integer} tamamlandı · {remaining, number, integer} kaldı",
	"planning.epics.selectPriority": "Öncelik seçin",
	"planning.epics.selectProject": "Proje seçin",
	"planning.epics.titlePlaceholder": "Epik başlığı",
	"planning.flowCharts.title": "Akış (son 6 hafta)",
	"planning.metric.abandoned-claims.computation":
		"Seçilen aralıkta, kalp atışını durdurduktan sonra sahiplenmeleri geri alınan ya da hâlâ bayat oturum tarafından tutulan ajan oturumlarının sayısı.",
	"planning.metric.abandoned-claims.definition":
		"Bir ajanın, sahiplendiği dosyaları bitirmek veya bırakmak yerine ne sıklıkla sessiz kaldığı.",
	"planning.metric.abandoned-claims.label": "Terk edilen sahiplenmeler",
	"planning.metric.aging-wip.computation":
		"Şu anda açık olan her in_progress/in_review işi için sahiplenmeden bu yana geçen yaş; bu aralığın döngü süresi p50/p90 değerlerine göre çizilir.",
	"planning.metric.aging-wip.definition":
		"Hâlâ açık olan işlerin devam etme veya inceleme durumunda ne kadar süredir beklediği — takılı işler bitmeden önce burada görünür.",
	"planning.metric.aging-wip.label": "Yaşlanan WIP",
	"planning.metric.arrival-vs-completion.computation":
		"Net = kova başına oluşturulan işler − tamamlanan işler; pozitif net, birikimin büyüdüğünü gösterir.",
	"planning.metric.arrival-vs-completion.definition":
		"Birikimin kova kova büyüyüp büyümediği ya da küçüldüğü.",
	"planning.metric.arrival-vs-completion.label": "Gelen ve tamamlanan",
	"planning.metric.autonomy-ratio.computation":
		"Otonomi oranı = sahiplik süresi ÷ toplam döngü süresi; ajan sahipliği tutmuş tamamlanan iş başına.",
	"planning.metric.autonomy-ratio.definition":
		"Tamamlanan bir işin döngü süresinin ne kadarında bir ajanın işi denetimsiz elinde tuttuğu.",
	"planning.metric.autonomy-ratio.label": "Otonomi oranı",
	"planning.metric.bug-share.computation":
		"Hata payı = hata türlü tamamlanan işler ÷ tüm tamamlanan işler, kova başına; tamamlanması olmayan kovalar sıfır değil boşluk olarak gösterilir.",
	"planning.metric.bug-share.definition":
		"Tamamlanan işlerin her kovada ne kadarının yeni iş değil hata düzeltmesi olduğu.",
	"planning.metric.bug-share.label": "Hata payı",
	"planning.metric.code-heatmap-contention.computation":
		"Dizinler/yollar, seçilen aralıkta claim_files denemesi orada reddedilen veya geçersiz kılınan farklı işlerin sayısına göre boyutlandırılır.",
	"planning.metric.code-heatmap-contention.definition":
		"Kod tabanının hangi bölümleri ajanların dosya sahiplenmeleri yüzünden çakışmasına ve paralelliğin engellenmesine neden oluyor.",
	"planning.metric.code-heatmap-contention.label": "Filonun sıraya girdiği yer",
	"planning.metric.code-heatmap.computation":
		"Dizinler/yollar, seçilen aralıktaki dosya sahiplenme geçmişinde orada dosya sahiplenen farklı işlerin sayısına göre boyutlandırılır.",
	"planning.metric.code-heatmap.definition":
		"Kod tabanının hangi bölümleri dosya sahiplenmelerine göre en çok iş görüyor.",
	"planning.metric.code-heatmap.label": "İşin yoğunlaştığı yer",
	"planning.metric.cumulative-flow.computation":
		"Birikim/yapılacak, devam ediyor, incelemede ve tamamlandı durumlarındaki işlerin kova başına yığılmış sayımı.",
	"planning.metric.cumulative-flow.definition":
		"Zaman içinde her durum kategorisinde kaç iş bulunduğu — genişleyen bant, işin nerede tıkandığını gösterir.",
	"planning.metric.cumulative-flow.label": "Kümülatif akış",
	"planning.metric.cycle-time.computation":
		"Döngü süresi = tamamlandı − sahiplenildi, seçilen aralıkta tamamlanan işler için.",
	"planning.metric.cycle-time.definition":
		"Birisi bir işe başladıktan sonra üzerindeki etkin çalışmanın ne kadar sürdüğü.",
	"planning.metric.cycle-time.label": "Döngü süresi",
	"planning.metric.flow-efficiency.computation":
		"Akış verimliliği = sahiplik süresi ÷ teslim süresi (hazır → tamamlandı), seçilen aralıkta tamamlanan sahiplenilmiş işler için.",
	"planning.metric.flow-efficiency.definition":
		"Bir işin hazır olmaktan tamamlanmaya kadar geçen toplam süresinin ne kadarının gerçek ajan çalışması, ne kadarının bekleme olduğu.",
	"planning.metric.flow-efficiency.label": "Akış verimliliği",
	"planning.metric.gate-rejections.computation":
		"Seçilen aralıkta incelemeden devam ediyor durumuna geri taşınan işlerin sayısı.",
	"planning.metric.gate-rejections.definition":
		"İncelemenin, işi onaylamak yerine ne sıklıkla yeniden çalışmaya geri gönderdiği.",
	"planning.metric.gate-rejections.label": "Kapı reddetmeleri",
	"planning.metric.human-interventions.computation":
		"İncelemeden geri gönderilme sayısı, artı incelemeden geçtiyse onay için bir; tamamlanan iş başına.",
	"planning.metric.human-interventions.definition":
		"Tamamlanan bir işin kaç inceleme kararına ihtiyaç duyduğu.",
	"planning.metric.human-interventions.label": "İnsan müdahaleleri",
	"planning.metric.lead-time.computation":
		"Teslim süresi = tamamlandı − hazır, seçilen aralıkta tamamlanan işler için.",
	"planning.metric.lead-time.definition":
		"Bir işin çalışmaya hazır hâle gelmesinden tamamlanmasına kadar ne kadar beklediği.",
	"planning.metric.lead-time.label": "Teslim süresi",
	"planning.metric.lease-expiries.computation":
		"Seçilen aralıkta, sahibi olan ajan kalp atışını durdurduğu için geri alınan iş sahipliklerinin sayısı.",
	"planning.metric.lease-expiries.definition":
		"Bir ajanın iş ortasında çökmesi ve iş üzerindeki sahipliğinin geri alınmasının ne sıklıkla gerektiği.",
	"planning.metric.lease-expiries.label": "Sahiplik süresi dolmaları",
	"planning.metric.review-latency.computation":
		"İnceleme gecikmesi = tamamlandı − ilk kez incelemeye girildi, seçilen aralıkta tamamlanan işler için.",
	"planning.metric.review-latency.definition":
		"Bir işin bir insan onayı gelmeden önce incelemede ne kadar beklediği.",
	"planning.metric.review-latency.label": "İnceleme gecikmesi",
	"planning.metric.throughput.computation":
		"Kova başına (gün veya hafta) tamamlanmaya ulaşan işlerin sayısı.",
	"planning.metric.throughput.definition": "Fabrikanın kova başına kaç iş bitirdiği.",
	"planning.metric.throughput.label": "Çıktı",
	"planning.metric.time-in-progress.computation":
		"Devam etme süresi = incelemeye girildi (inceleme atlandıysa tamamlandı) − sahiplenildi, seçilen aralıkta tamamlanan işler için.",
	"planning.metric.time-in-progress.definition":
		"Bir işin incelemeden önce etkin olarak üzerinde çalışılarak ne kadar süre geçirdiği.",
	"planning.metric.time-in-progress.label": "Devam etme süresi",
	"planning.metric.wip-cap-pressure.computation":
		"Seçilen aralıkta projenin ajan WIP sınırını aştığı için reddedilen claim_issue çağrılarının sayısı.",
	"planning.metric.wip-cap-pressure.definition":
		"Projenin ajan WIP sınırı zaten dolduğu için bir sahiplenmenin ne sıklıkla reddedildiği.",
	"planning.metric.wip-cap-pressure.label": "WIP sınırı baskısı",
	"planning.metric.wip.computation": "in_progress durumundaki işlerin sayısı, günlük örneklenir.",
	"planning.metric.wip.definition":
		"Seçilen aralıkta aynı anda kaç işin etkin olarak devam ettiği.",
	"planning.metric.wip.label": "Zaman içinde WIP",
	"planning.metrics.band.codeHotspots": "Kod sıcak noktaları",
	"planning.metrics.band.codeHotspotsSummary":
		"Ajanların kod tabanının hangi bölümlerinde çalıştığı.",
	"planning.metrics.band.efficiency": "Verimlilik ve iş birliği",
	"planning.metrics.band.efficiencySummary":
		"Ajanların tek başına ne kadar iş bitirdiği ve incelemelerin ne kadar sürdüğü.",
	"planning.metrics.band.factoryHealth": "Fabrika sağlığı",
	"planning.metrics.band.factoryHealthSummary":
		"Ajanların işi nasıl sahiplendiği, elinde tuttuğu ve geri bıraktığına dair uyarı işaretleri.",
	"planning.metrics.band.flow": "Akış",
	"planning.metrics.caption.agingWip":
		"Şu anda açık olan her iş için sahiplenmeden bu yana geçen süre, bu aralığın döngü süresi p50/p90 değerlerine göre — takılı işler bitmeden önce görünür ve yüzdelikleri çarpıtır",
	"planning.metrics.caption.arrivalVsCompletion":
		"Kova başına oluşturulan ve tamamlanan işler, net farkla birlikte — birikim büyüyor mu, eriyor mu?",
	"planning.metrics.caption.bugShare":
		"Tamamlanan iş hacminde hataların payı — yükselen bir eğilim yalnızca hacim değil, kalite sinyalidir",
	"planning.metrics.caption.cumulativeFlow":
		"Zaman içinde durum kategorisi başına iş sayısı — genişleyen bant, fabrikanın tıkandığı yerdir",
	"planning.metrics.caption.flowEfficiency":
		"Sahiplik süresi ÷ teslim süresi — beklemenin ne kadarı, yalnızca işin değil, ajan kaynaklıydı",
	"planning.metrics.caption.timeInProgress":
		"İnceleme gecikmesinin kendi dökümü aşağıda, “Verimlilik ve iş birliği” bölümünde",
	"planning.metrics.duration.days": "{value} g",
	"planning.metrics.duration.hours": "{value} sa",
	"planning.metrics.duration.minutes": "{value} dk",
	"planning.metrics.duration.seconds": "{value} sn",
	"planning.metrics.factoryHealthIntro":
		"Seçilen aralıkta fabrikanın kendisine ait arıza sinyalleri — düşük bir arka plan oranı normaldir; tek bir sıfır olmayan kutucuğa değil, eğilime bakın",
	"planning.metrics.from": "Başlangıç",
	"planning.metrics.fromDate": "Başlangıç tarihi",
	"planning.metrics.granularity": "Ayrıntı düzeyi",
	"planning.metrics.granularity.daily": "Günlük",
	"planning.metrics.granularity.weekly": "Haftalık",
	"planning.metrics.granularityLabel": "Grafik ayrıntı düzeyi",
	"planning.metrics.humanInterventionsTitle": "İş başına insan müdahalesi",
	"planning.metrics.loading": "Metrikler yükleniyor…",
	"planning.metrics.tile.avg": "Ort.",
	"planning.metrics.tile.count": "Sayı",
	"planning.metrics.tile.p50": "p50",
	"planning.metrics.tile.p90": "p90",
	"planning.metrics.to": "Bitiş",
	"planning.metrics.toDate": "Bitiş tarihi",
	"planning.sprints.activeNoticeAfter": " şu anda etkin.",
	"planning.sprints.activeNoticeBefore": "Sprint ",
	"planning.sprints.complete": "Sprint'i tamamla",
	"planning.sprints.completeConfirm": "Evet, tamamla",
	"planning.sprints.completeHeading": "Sprint tamamlandı: {name}",
	"planning.sprints.completePrompt": "“{name}” tamamlansın mı?",
	"planning.sprints.completeTitle": "Tamamlandı olarak işaretlensin mi?",
	"planning.sprints.completedIssues": "Tamamlanan işler",
	"planning.sprints.copyLinkLabel": "{sprint} sprint'ine bağlantıyı kopyala",
	"planning.sprints.count": "{count, plural, one {# sprint} other {# sprint}}",
	"planning.sprints.create.activeWarning":
		"Zaten etkin bir sprint var. Aynı anda yalnızca bir sprint etkin olabilir — sunucu ikinci bir sprint'i etkinleştirmeyi reddeder.",
	"planning.sprints.create.creating": "Oluşturuluyor…",
	"planning.sprints.create.submit": "Sprint oluştur",
	"planning.sprints.dateRangeTo": "ile",
	"planning.sprints.empty": "Henüz sprint yok.",
	"planning.sprints.emptyDescription":
		"İşleri zaman kutulu döngülere ayırmak için bir sprint oluşturun.",
	"planning.sprints.field.endDate": "Bitiş tarihi (isteğe bağlı)",
	"planning.sprints.field.goal": "Hedef (isteğe bağlı)",
	"planning.sprints.field.name": "Ad",
	"planning.sprints.field.startDate": "Başlangıç tarihi (isteğe bağlı)",
	"planning.sprints.goalPlaceholder": "Bu sprint'te ne başarmak istiyorsunuz?",
	"planning.sprints.issuesLabel": "İşler:",
	"planning.sprints.loadError": "Sprint'ler yüklenemedi. Yeniden deneyin.",
	"planning.sprints.loading": "Sprint'ler yükleniyor…",
	"planning.sprints.namePlaceholder": "örn. Sprint 1",
	"planning.sprints.new": "Yeni sprint",
	"planning.sprints.noEndDate": "bitiş tarihi yok",
	"planning.sprints.noStartDate": "Başlangıç tarihi yok",
	"planning.sprints.status.active": "etkin",
	"planning.sprints.status.completed": "tamamlandı",
	"planning.sprints.status.planned": "planlandı",
	"planning.sprints.storyPointsLabel": "Hikâye puanı:",
	"planning.sprints.viewIssues": "İşleri gör",
	"planning.velocity.completedSp": "Tamamlanan SP",
	"planning.velocity.empty": "Henüz tamamlanmış sprint yok",
	"planning.velocity.loading": "Hız yükleniyor…",
	"planning.velocity.title": "Hız",
	"planning.velocity.totalSp": "Toplam SP",
} satisfies Partial<Record<PlanningKey, string>>;
