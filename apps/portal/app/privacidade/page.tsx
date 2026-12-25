import type { Metadata } from "next";
import { SectionHeading } from "@/components/ui";

export const metadata: Metadata = {
  title: "Política de privacidade",
  description: "Como a AurumBit trata seus dados e os dos seus clientes, em conformidade com a LGPD.",
  robots: { index: true, follow: true },
};

export default function PrivacidadePage() {
  return (
    <main className="min-h-screen bg-bg0 pt-24">
      <div className="container-portal max-w-3xl py-12">
        <SectionHeading
          id="privacidade-title"
          eyebrow="Legal"
          title="Política de privacidade"
          subtitle="Como tratamos seus dados e os dos seus clientes, com cuidado de verdade e em conformidade com a Lei Geral de Proteção de Dados (LGPD)."
        />
        <div className="prose-aurum mt-8 space-y-6 text-body leading-relaxed text-text2">
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">1. Quem somos</h2>
            <p>
              A AurumBit ("nós") desenvolve e licencia programas de computador para empresas.
              Esta política descreve como coletamos, usamos, armazenamos e protegemos dados pessoais
              em conformidade com a LGPD (Lei nº 13.709/2018).
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">2. Dados que coletamos</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>Dados de cadastro: nome, e-mail, telefone/WhatsApp, empresa.</li>
              <li>Dados de uso: logs de ativação, dispositivo e versão do programa.</li>
              <li>Dados de pagamento: processados pelo provedor de pagamento (não armazenamos cartão).</li>
              <li>Dados de suporte: mensagens trocadas no atendimento.</li>
            </ul>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">3. Como usamos</h2>
            <p>
              Para entregar o programa, validar a licença, prestar suporte, emitir nota fiscal,
              cumprir obrigações legais e melhorar o serviço. Não vendemos dados pessoais.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">4. Compartilhamento</h2>
            <p>
              Apenas com provedores necessários (pagamento, infraestrutura, e-mail) sob contrato
              de confidencialidade. Nunca para fins de marketing de terceiros.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">5. Seus direitos (LGPD)</h2>
            <p>
              Você pode solicitar acesso, correção, exclusão, portabilidade e revogação de consentimento
              a qualquer momento, pelo e-mail contato@aurumbit.com. Respondemos em prazo razoável.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">6. Segurança</h2>
            <p>
              Adotamos medidas técnicas e administrativas para proteger seus dados, incluindo acesso
              restrito, registros de uso e criptografia em trânsito. Não prometemos "segurança absoluta"
              — nenhuma empresa séria promete isso.
            </p>
          </section>
          <section>
            <h2 className="font-display text-title-page font-bold text-text1">7. Contato</h2>
            <p>
              Dúvidas sobre privacidade: <a href="mailto:contato@aurumbit.com" className="text-accent">contato@aurumbit.com</a>.
            </p>
          </section>
          <p className="text-caption text-text3">
            Última atualização: {new Date().getFullYear()}. Esta política pode ser atualizada; a versão vigente é a publicada nesta página.
          </p>
        </div>
      </div>
    </main>
  );
}
