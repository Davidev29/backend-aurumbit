import type { Metadata } from "next";
import { SectionHeading } from "@/components/ui";

export const metadata: Metadata = {
  title: "Termos de uso",
  description: "Termos e condições de uso dos programas e serviços AurumBit.",
  robots: { index: true, follow: true },
};

export default function TermosPage() {
  return (
    <main className="min-h-screen bg-bg0 pt-24">
      <div className="container-portal max-w-3xl py-12">
        <SectionHeading
          id="termos-title"
          eyebrow="Legal"
          title="Termos de uso"
          subtitle="As regras de uso dos programas e serviços AurumBit. Leia antes de contratar."
        />
        <div className="mt-8 space-y-6 text-body leading-relaxed text-text2">
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">1. Aceitação</h2>
            <p>Ao contratar ou usar os programas AurumBit, você concorda com estes termos.</p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">2. Licença de uso</h2>
            <p>
              A chave liberada após o pagamento autoriza o uso do programa nos computadores do plano
              contratado (1 no Base, 3 no Pro, 50 ou mais no Enterprise), enquanto a assinatura estiver ativa.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">3. Funcionamento offline</h2>
            <p>
              Os programas funcionam até 7 dias sem internet nos planos Base e Pro, e até 30 dias no
              Enterprise. Quando a internet volta, tudo se atualiza sozinho.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">4. Pagamento</h2>
            <p>
              Pagamento por Pix, boleto ou cartão, em ambiente seguro. O total e as condições aparecem
              escritos antes de você confirmar. A chave é liberada após a confirmação do pagamento.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">5. Cancelamento</h2>
            <p>
              Você pode cancelar quando quiser, sem multa e sem burocracia. As condições completas
              (prazos, reembolso e o que acontece com o acesso) ficam escritas antes de você confirmar
              o pagamento. Fale com nosso atendimento: contato@aurumbit.com.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">6. Dados e LGPD</h2>
            <p>
              Seus dados e os dos seus clientes são tratados com cuidado, seguindo a LGPD. Veja a
              <a href="/privacidade" className="text-accent"> Política de privacidade</a>.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">7. Suporte</h2>
            <p>
              Atendimento em português. Pro com prioridade; Enterprise com gerente dedicado.
              Tempos de resposta por plano: [a confirmar].
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">8. Contato</h2>
            <p>
              Dúvidas: <a href="mailto:contato@aurumbit.com" className="text-accent">contato@aurumbit.com</a>.
            </p>
          </section>
          <p className="text-caption text-text3">
            Última atualização: {new Date().getFullYear()}.
          </p>
        </div>
      </div>
    </main>
  );
}
