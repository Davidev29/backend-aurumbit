# DESIGN.md — Módulo Administrativo Aurum

> Documento do design system **do admin** (`apps/admin`). Tokens canônicos e regras
> travadas vivem em `docs/design-system/DS.md` (Aurum DS v1) — este arquivo documenta
> **o que está implementado** em código de UI, sem inventar token que não existe.

## 1. Tema e princípios

- Ferramenta de operação: densidade alta, hierarquia por peso e espaço, não por cor.
- Light e dark completos, trocados por `data-theme`/classe `dark`; cores sempre via
  `var(--*)` (nunca `dark:` para cor).
- Marca sóbria: dourado Aurum (`--accent`) como único acento funcional.
- Acessibilidade como requisito: alvo mínimo 44px, foco visível só em `:focus-visible`,
  erro nunca só por cor, `prefers-reduced-motion` e `forced-colors` respeitados.

## 2. Cores (tokens implementados)

| Papel | Token | Uso |
|---|---|---|
| Fundo app | `--bg-0` | moldura do shell |
| Fundo superfície | `--bg-1` | cards, tabelas, modais |
| Fundo elevado | `--bg-2` | inputs, popovers, headers de tabela |
| Texto | `--text-1/2/3` | primário / secundário / decorativo (nunca funcional) |
| Acento | `--accent`, `--accent-soft`, `--accent-ink` | ação primária, seleção |
| Perigo | `--danger`, `--danger-soft` | destrutivo, erro |
| Sucesso/atenção/info | `--ok`, `--warn`, `--info` (+ soft) | badges e estados |
| Bordas | `--border-1/2/3` | divisória / controle / ênfase |
| Scrim | `--scrim` | backdrop de modal/drawer |

## 3. Tipografia

- Stack do sistema (`--font-sans`), zero webfont (offline-first, sem FOUT).
- Escala: `title-page` 1.25/700 · `section` 1.06/700 · `headline` .94/600 ·
  `body` .94/400 · `callout` .85 · `caption` .8 · `micro` .75/600 · `kpi` 1.6/700.
- Pesos permitidos: 400/600/700 (800 só logo).
- Dinheiro, IDs, MFA e JSON: `--font-mono` + `tabular-nums` (classe `mono`/`tnum`).

## 4. Componentes (`apps/admin/components/ui`)

### Dialog (`Dialog.tsx`)
- Portal no `document.body`; header (título + descrição opcional + fechar) / corpo / footer.
- Foco inicial síncrono no primeiro campo; **foco preso** no painel (Tab/Shift+Tab ciclam).
- `Esc` fecha **só o diálogo do topo** (pilha p/ diálogos aninhados); backdrop fecha;
  `pending` trava tudo.
- Foco devolvido ao gatilho ao fechar; scroll da página travado enquanto aberto.
- Tamanhos `sm/md/lg/xl`; material `opaque` (padrão) ou `glass` (exceção de clientes).
- Entrada 240ms / saída 180ms (só transform+opacity).
- `DestructiveConfirm`: confirmação curta de 2 estados.

### Button (`Button.tsx`)
- Variantes `primary · secondary · destructive · ghost · quiet · icon`; tamanhos `sm/md/lg`.
- `loading` troca o rótulo por verbo+… preservando largura; `disabled` sempre com `title` do motivo.

### Campos (`Field.tsx`)
- `Field` (label 600 + hint + erro `role=alert`), `Input`, `Textarea`, `PasswordInput`
  (revelar custom), `CodeInput` (MFA mono, cola, auto-submit).
- `NumberInput`: texto numérico com stepper −/+ próprio (sem spinner nativo).
- `FileInput`: input nativo invisível + área tracejada própria com drag & drop e limpar.

### Select (`Select.tsx`) — 100% custom
- Botão `combobox` + popover portalizado (não é clipado por dialog), listbox ARIA.
- Teclado: Enter/Espaço/↓ abrem; ↑↓/Home/End navegam; Enter seleciona; Esc fecha;
  Tab fecha; busca por digitação. Opção ativa via `aria-activedescendant`.

### Escolha (`Choice.tsx`)
- `Checkbox`, `RadioGroup` (`list` ou `cards`) e `Switch`: elemento nativo invisível
  (semântica/teclado preservados) + pintura própria via `peer-checked`/`peer-focus-visible`.

### Data (`DatePicker.tsx`) — 100% custom
- Texto com máscara `dd/mm/aaaa` + calendário popover (grade de dias, navegação por mês).
- Teclado: setas movem dia, PgUp/PgDn mês, Enter seleciona, Esc fecha. Valor externo ISO.

### Divulgação (`Disclosure.tsx`)
- Substitui `<details>/<summary>`: botão `aria-expanded`/`aria-controls` + região animada
  por `grid-template-rows`.

### Base
- `Badge`/`Dot` (tom + ícone + rótulo textual), `Card`/`KpiCard` (valor mono, aviso de dado
  parcial), `Table`/`Pager` (caption obrigatória, numérico à direita), `Tabs`/`Segmented`
  (roving tabindex), `Toaster` (único canal de alertas).

## 5. Layout

- Shell: sidebar fixa (desktop) / drawer (mobile) + header + `main` com `max-w-6xl`.
- Skip-link sempre presente; `main` com `id="conteudo"` e `tabIndex=-1`.
- Grid por utilidades Tailwind; espaçamento em múltiplos de 4px.

## 6. Profundidade

- Raios: 8 (sm) · 10 (base) · 14 (card) · 18 (modal).
- Sombras em 3 níveis (`--shadow-1/2/3`), sem sombra colorida.
- Vidro só no chrome (`glass-chrome`) e no modal de clientes (`glass-modal`, exceção);
  cards e dropdowns são opacos.

## 7. Do's & Don'ts

**Do**
- Use os primitives de `components/ui` para qualquer controle.
- Mantenha o foco visível via `focus-ring` (`:focus-visible`).
- Dê `title` a todo botão desabilitado explicando o motivo.
- Prefira texto + ícone a cor sozinha para estado.

**Don't**
- Não use `<select>`, `<input type="date|file|number">`, `<details>` ou checkbox/radio
  nativos visualmente: os primitives customizados cobrem todos.
- Não use `text-3` para texto funcional.
- Não use `layoutId` fora de `sidebar-active-pill` e `tab-underline`.
- Não edite valores de token em `globals.css` sem propor revisão do DS.

## 8. Responsividade

- Alvos de toque ≥ 44px; sidebar vira drawer abaixo de `lg`.
- Tabelas rolam horizontalmente; dialogs usam `max-h-[85vh]` com scroll interno.
- Movimento reduzido desliga shimmer/shake e animações não essenciais.

## 9. Prompt guide (para agentes)

Ao criar UI nova no admin:
1. Composição: `Dialog` para modal, `Field`+`Input/Select/DatePicker/...` para formulário,
   `Button` para ação, `Badge` para estado, `Table` para dados.
2. Estados: loading, vazio, erro e sem permissão são obrigatórios (`feedback/*`).
3. Texto pt-BR, verbo + objeto em títulos de ação e botões.
4. Rode `pnpm typecheck && pnpm lint && pnpm test && pnpm build` antes de entregar.
