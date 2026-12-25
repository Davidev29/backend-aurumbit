import { Suspense } from "react";
import dynamic from "next/dynamic";
import { PortalProvider } from "@/lib/portal-context";
import { Navbar, Footer, StickyCta, BackToTop } from "@/components/layout";
import { Hero, ProductsSection, PurposeSection, ServicesSection, ITDepartmentSection, AiAgentsSection, CostBenefitSection, AssuranceSection, HowItWorksSection, FaqSection, FinalCTASection } from "@/components/sections";
import { AuthModalWrapper } from "@/components/auth/AuthModalWrapper";
import { LoginParamOpener } from "@/components/auth/LoginParamOpener";
import { mockCatalogPage } from "@/lib/mocks";
import { joinPtBr, normalizePlatforms, operatingSystemsFrom, platformLabel } from "@/lib/platforms";
import { fetchCatalogFromUpstream } from "@/lib/catalog";
import { resolveUpstream } from "@/lib/upstream";

const ChatWidget = dynamic(
  () => import("@/components/support/ChatWidget").then((m) => m.ChatWidget),
  { ssr: false }
);

export const revalidate = 60;

const FAQS = [
  {
    question: "Funciona sem internet mesmo?",
    answer:
      "Sim. Os programas funcionam offline por natureza — a internet só é usada para validar a licença e trazer novidades. Se a conexão cair no meio do expediente, o trabalho continua.",
  },
  {
    question: "Como instalo? Preciso de técnico?",
    answer:
      "Não. Você recebe a chave após a confirmação do pagamento e segue um passo a passo simples no próprio computador. Se travar, nosso atendimento ajuda em português.",
  },
  {
    question: "Em quantos computadores posso usar?",
    answer:
      "Depende do plano: 1 computador no Base, 3 no Pro e 50 ou mais no Enterprise. As regras para trocar de computador estão escritas no seu plano — e se precisar, nosso atendimento ajuda em português.",
  },
  {
    question: "Quais são as formas de pagamento?",
    answer:
      "Pix, boleto ou cartão, em ambiente de pagamento seguro. O total e as condições aparecem escritos antes de você confirmar, e a chave é liberada após a confirmação do pagamento.",
  },
  {
    question: "Posso cancelar quando quiser?",
    answer:
      "Sim. Você pode cancelar quando quiser, sem multa e sem burocracia. As condições completas (prazos, reembolso e o que acontece com o acesso) ficam escritas antes de você confirmar o pagamento, e nosso atendimento explica tudo em português: contato@aurumbit.com.",
  },
  {
    question: "Meus dados e os dos meus clientes estão protegidos?",
    answer:
      "Sim, com cuidado de verdade: acesso só para quem você autorizar, registros de uso e práticas alinhadas à lei de proteção de dados (LGPD). Não prometemos “segurança absoluta” — nenhuma empresa séria promete isso — mas tratamos seus dados com responsabilidade e explicamos como, se você pedir.",
  },
  {
    question: "Roda no meu computador?",
    // Resposta escrita no corpo da página a partir de `products.platforms`
    // (union do catálogo) — ver `sitePlatforms`. Sem dado declarado, a própria
    // resposta diz que não sabemos, em vez de prometer SO fixo.
    answer: "",
  },
  {
    question: "Tem teste grátis?",
    answer:
      "Ainda não oferecemos teste grátis. Se isso for importante para a sua decisão, fale com a gente — estamos avaliando e queremos entender sua necessidade: contato@aurumbit.com.",
  },
  {
    question: "Se eu trocar de computador, perco a chave?",
    answer:
      "Não. As regras para trocar de computador estão escritas no seu plano — e se precisar, nosso atendimento ajuda em português.",
  },
];

export default async function LandingPage() {
  // Server Component: primeira pintura + SEO com dados reais do catálogo (API).
  // Em dev sem API configurada, usa mock apenas como fallback local.
  let products = mockCatalogPage("", null).data;
  const resolved = resolveUpstream();
  if (resolved.kind === "upstream") {
    try {
      products = await fetchCatalogFromUpstream(resolved.base);
    } catch {
      if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
        throw new Error("Falha ao carregar catálogo do backend.");
      }
      // fallback local em dev/build quando API indisponível
      products = mockCatalogPage("", null).data;
    }
  } else if (resolved.kind === "missing") {
    if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
      throw new Error("API_INTERNAL_URL não configurada.");
    }
    products = mockCatalogPage("", null).data;
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://aurumbit.com";

  // Resumo honesto do que o site suporta (union dos produtos), usado no FAQ.
  // Vazio = não temos dado; a resposta do FAQ diz isso explicitamente.
  const sitePlatforms = normalizePlatforms(
    products.flatMap((p) => normalizePlatforms(p.platforms))
  );
  const platformsFaqAnswer =
    sitePlatforms.length > 0
      ? `Sim, em ${joinPtBr(sitePlatforms.map(platformLabel))}. Cada plano libera um número de computadores: 1 no Base, 3 no Pro e 50 ou mais no Enterprise.`
      : "Cada produto informa as plataformas suportadas na vitrine. Se a sua não aparecer, fale com a gente em português: contato@aurumbit.com.";

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${siteUrl}/#organizacao`,
        name: "AurumBit",
        url: siteUrl,
        email: "contato@aurumbit.com",
      },
      {
        "@type": "WebSite",
        "@id": `${siteUrl}/#site`,
        url: siteUrl,
        name: "AurumBit",
        inLanguage: "pt-BR",
        publisher: { "@id": `${siteUrl}/#organizacao` },
      },
      ...products.map((p) => {
        const minCents = p.plans.length > 0
          ? Math.min(...p.plans.map((plan) => plan.priceCents))
          : null;
        // `operatingSystem` deixou de ser fixo ("Windows, macOS"): vem das
        // plataformas REAIS do produto. Sem dado → o campo é OMITIDO em vez
        // de inventar (um rich-result com SO errado custa mais que sem SO).
        // Mesma regra para `offers`: `Math.min()` de lista vazia daria
        // `Infinity` e publicaria `price: "Infinity"`.
        const operatingSystem = operatingSystemsFrom(p.platforms);
        return {
          "@type": "SoftwareApplication",
          name: p.name,
          url: `${siteUrl}/#produtos`,
          applicationCategory: "BusinessApplication",
          ...(operatingSystem ? { operatingSystem } : {}),
          inLanguage: "pt-BR",
          ...(minCents !== null
            ? {
                offers: {
                  "@type": "Offer",
                  priceCurrency: "BRL",
                  price: (minCents / 100).toFixed(2),
                  availability: "https://schema.org/InStock",
                },
              }
            : {}),
        };
      }),
      {
        "@type": "FAQPage",
        mainEntity: FAQS.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: faq.answer || platformsFaqAnswer,
          },
        })),
      },
      {
        "@type": "HowTo",
        name: "Como começar a usar a AurumBit",
        inLanguage: "pt-BR",
        step: [
          { "@type": "HowToStep", name: "Escolha o plano e pague", text: "Pix, boleto ou cartão, com o total e as condições escritos antes de você confirmar." },
          { "@type": "HowToStep", name: "Receba a chave de ativação", text: "Liberada logo após a confirmação do pagamento, com o passo a passo para instalar." },
          { "@type": "HowToStep", name: "Instale e volte ao trabalho", text: "Instale nos computadores do seu plano e use com ou sem internet." },
        ],
      },
    ],
  };

  return (
    <PortalProvider>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <div className="min-h-screen bg-bg0">
        <Navbar />
        <main id="main-content" tabIndex={-1} className="pt-0 focus:outline-none">
          <Hero />
          <ProductsSection products={products} />
          <PurposeSection />
          <HowItWorksSection />
          <ServicesSection />
          <ITDepartmentSection />
          <AiAgentsSection />
          <CostBenefitSection />
          <AssuranceSection />
          <FaqSection />
          <FinalCTASection />
        </main>
        <Footer />
        <StickyCta />
        <BackToTop />
        <ChatWidget origin="landpage" />
        <AuthModalWrapper />
        <Suspense fallback={null}>
          <LoginParamOpener />
        </Suspense>
      </div>
    </PortalProvider>
  );
}
