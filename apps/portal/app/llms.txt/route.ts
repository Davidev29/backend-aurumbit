const TEXT = `AurumBit — resumo para assistentes e buscadores
Site: https://aurumbit.com
Idioma: português (Brasil)

O que é: programas prontos para empresas, que continuam funcionando mesmo sem internet.

Fatos:
- Funciona até 7 dias sem internet nos planos Base e Pro; até 30 dias no Enterprise. Quando a internet volta, tudo se atualiza sozinho.
- Máquinas por chave: 1 no Base, 3 no Pro, 50 ou mais no Enterprise.
- Pagamento: Pix, boleto ou cartão, em ambiente seguro.
- O total e as condições aparecem escritos antes de confirmar.
- A chave é liberada após a confirmação do pagamento.
- Suporte em português (Pro com prioridade; Enterprise com gerente dedicado).
- Dados tratados com cuidado, seguindo a LGPD.
- Soluções sob medida, integrações e agentes de IA para operações complexas.
- Setor de TI terceirizado: descrição clara, transparência e confidencialidade.
- Atendimento: contato@aurumbit.com

Navegação:
- Planos e preços: /#produtos
- Dores e soluções: /#solucoes
- Como funciona: /#como-funciona
- Soluções sob medida: /#servicos
- Setor de TI terceirizado: /#ti-terceirizado
- Agentes de IA: /#ia-especialistas
- Custo-benefício: /#custo-beneficio
- Garantias: /#garantias
- Dúvidas: /#faq
- Chamada final: /#comecar
`;

export const revalidate = 60;

export async function GET() {
  return new Response(TEXT, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
