import type { Metadata } from "next";
import { SectionHeading } from "@/components/ui";

export const metadata: Metadata = {
  title: "Cancelamento",
  description: "Como cancelar seu plano AurumBit, sem multa e sem burocracia.",
  robots: { index: true, follow: true },
};

export default function CancelamentoPage() {
  return (
    <main className="min-h-screen bg-bg0 pt-24">
      <div className="container-portal max-w-3xl py-12">
        <SectionHeading
          id="cancelamento-title"
          eyebrow="Legal"
          title="Cancelamento"
          subtitle="Você pode cancelar quando quiser, sem multa e sem burocracia."
        />
        <div className="mt-8 space-y-6 text-body leading-relaxed text-text2">
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">Como cancelar</h2>
            <p>
              Fale com nosso atendimento em português pelo e-mail{" "}
              <a href="mailto:contato@aurumbit.com?subject=Cancelamento" className="text-accent">
                contato@aurumbit.com
              </a>{" "}
              ou pelo chat da landing. Informe o e-mail da conta e o motivo (opcional). Cancelamos e
              confirmamos por escrito.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">O que acontece após o cancelamento</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>O acesso continua até o fim do período já pago.</li>
              <li>Sem cobrança adicional após o cancelamento.</li>
              <li>Sem multa, sem taxa, sem burocracia.</li>
              <li>Seus dados podem ser exportados antes do encerramento (solicite ao atendimento).</li>
            </ul>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">Reembolso</h2>
            <p>
              As condições de reembolso (prazo e elegibilidade) ficam escritas antes de você confirmar o
              pagamento e são explicadas pelo atendimento. Em caso de dúvida, fale com a gente.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">Troca de computador</h2>
            <p>
              As regras para trocar de computador por chave estão escritas no seu plano. Se precisar de
              ajuda, nosso atendimento auxilia em português.
            </p>
          </section>
          <p className="text-caption text-text3">
            Condições completas também em <a href="/termos" className="text-accent">Termos de uso</a> e{" "}
            <a href="/privacidade" className="text-accent">Política de privacidade</a>.
          </p>
        </div>
      </div>
    </main>
  );
}
