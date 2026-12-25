"use client";

import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "framer-motion";
import { Reveal } from "@/components/motion";
import { scrollToSelector } from "@/lib/scroll";
import { Button, GoldIcon, SectionHeading } from "@/components/ui";
import { LeadForm } from "@/components/leads/LeadForm";
import {
  Workflow,
  Plug,
  Layers,
  ShieldCheck,
  MessagesSquare,
  FileCheck,
  Wrench,
  LifeBuoy,
  ArrowRight,
  Check,
} from "lucide-react";
import { cn } from "@/lib/utils";

const EASE = [0.16, 1, 0.3, 1] as const;

/**
 * Problemas complexos que o programa pronto não cobre — e como a AurumBit
 * resolve sob medida. Copy em português simples, sem inventar cliente ou número.
 */
const PROBLEMS = [
  {
    icon: Workflow,
    title: "Regras que o padrão não cobre",
    description:
      "Processos com exceções, aprovações e validações específicas do seu segmento — do balcão ao backoffice.",
  },
  {
    icon: Plug,
    title: "Sistemas que precisam conversar",
    description:
      "Integrar ERPs, planilhas, APIs e sistemas antigos em um fluxo único, sem retrabalho manual.",
  },
  {
    icon: Layers,
    title: "Operação que muda rápido",
    description:
      "Negócio em crescimento e regras que evoluem — a solução acompanha, sem refazer tudo do zero.",
  },
  {
    icon: ShieldCheck,
    title: "Controle e rastreabilidade",
    description:
      "Quem fez o quê, quando e por quê, com permissões por papel e registro de cada decisão.",
  },
] as const;

const METHOD = [
  {
    icon: MessagesSquare,
    step: "01",
    title: "Diagnóstico",
    description: "Entendemos o problema real, não o sintoma. Sem compromisso.",
  },
  {
    icon: FileCheck,
    step: "02",
    title: "Desenho",
    description: "Proposta com escopo, prazo e preço fechados — você aprova antes de começar.",
  },
  {
    icon: Wrench,
    step: "03",
    title: "Construção",
    description: "Desenvolvimento acompanhado: você vê funcionando a cada etapa.",
  },
  {
    icon: LifeBuoy,
    step: "04",
    title: "Entrega e suporte",
    description: "Treino da equipe e ajuda em português depois da entrega.",
  },
] as const;

export function ServicesSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    if (reduce) return;
    const section = sectionRef.current;
    const video = videoRef.current;
    if (!section || !video) return;

    let raf = 0;
    const update = () => {
      const rect = section.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      // progresso 0..1 conforme a seção atravessa a viewport
      const progress = (vh - rect.top) / (vh + rect.height);
      const clamped = Math.max(0, Math.min(1, progress));
      // deslocamento parallax (vídeo move mais devagar que o scroll)
      const offset = (clamped - 0.5) * rect.height * 0.35;
      video.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [reduce]);

  // Lazy-load + play/pause conforme visibilidade (economia de CPU/bateria)
  useEffect(() => {
    const section = sectionRef.current;
    const video = videoRef.current;
    if (!section || !video) return;
    if (reduce) {
      video.pause();
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      { threshold: 0.1 }
    );
    io.observe(section);
    return () => io.disconnect();
  }, [reduce]);

  return (
    <section
      ref={sectionRef}
      id="servicos"
      className="section-py relative overflow-hidden bg-bg0"
      aria-labelledby="services-title"
    >
      {/* fundo: glow sutil */}
      <div
        className="pointer-events-none absolute left-1/2 top-0 h-[600px] w-[800px] -translate-x-1/2 rounded-full bg-gradient-gold-radial opacity-20 blur-3xl"
        aria-hidden="true"
      />

      {/* vídeo de fundo (loop infinito) + parallax no scroll */}
      <video
        ref={videoRef}
        className="pointer-events-none absolute left-0 top-[-15%] h-[130%] w-full object-cover opacity-60 will-change-transform"
        autoPlay={!reduce}
        muted
        loop={!reduce}
        playsInline
        preload="none"
        poster="/videos/secao-desenvolvimento-poster.jpg"
        aria-hidden="true"
      >
        <source src="/videos/secao-desenvolvimento.webm" type="video/webm" />
        <source src="/videos/secao-desenvolvimento.mp4" type="video/mp4" />
      </video>

      {/* camada de glass fino — sensação de sobreposição */}
      <div
        className="pointer-events-none absolute inset-0 bg-bg0/55 backdrop-blur-[6px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-bg0/30 via-transparent to-bg0/60"
        aria-hidden="true"
      />

      <div className="container-portal relative z-10">
        <SectionHeading
          id="services-title"
          eyebrow="Expertise sob medida"
          title={
            <>
              Quando o problema é complexo,{" "}
              <span className="text-accent">a solução é sob medida</span>
            </>
          }
          subtitle="Programa pronto resolve o comum. Quando sua operação tem regras próprias, processos únicos ou integrações que ninguém fez, a gente desenha a solução do zero — do diagnóstico à entrega."
        />

        {/* Problemas complexos */}
        <Reveal variant="slide-up" delay={0}>
          <div className="mx-auto mb-10 grid max-w-6xl gap-4 sm:gap-5 md:mb-12 md:grid-cols-2 lg:grid-cols-4">
            {PROBLEMS.map((problem, index) => {
              const ProblemIcon = problem.icon;
              return (
                <motion.article
                  key={problem.title}
                  className="glass-card card-accent-top group flex min-w-0 flex-col p-5 sm:p-6"
                  style={{ background: "color-mix(in srgb, var(--bg-2) 78%, transparent)" }}
                  initial={{ opacity: 0, y: 24 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: false, amount: 0.3, margin: "-60px" }}
                  transition={{
                    duration: 0.5,
                    delay: index * 0.06,
                    ease: EASE,
                  }}
                >
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <GoldIcon icon={ProblemIcon} size="md" variant="soft" />
                    <span className="inline-flex items-center justify-center rounded-lg bg-accent-soft px-2.5 py-1 font-display text-section font-extrabold text-accent transition-colors group-hover:bg-accent/15">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <h3 className="mb-2 font-display text-title-page font-bold text-text1">
                    {problem.title}
                  </h3>
                  <p className="text-body leading-relaxed text-text2">
                    {problem.description}
                  </p>
                </motion.article>
              );
            })}
          </div>
        </Reveal>

        {/* Método */}
        <Reveal variant="slide-up" delay={0.1}>
          <div className="mx-auto mb-8 max-w-5xl">
            <p className="mb-4 text-center font-mono text-caption text-accent">
              Como a gente resolve
            </p>
            <ol className="grid gap-3 sm:gap-4 md:grid-cols-4">
              {METHOD.map((step, index) => {
                const StepIcon = step.icon;
                return (
                  <li
                    key={step.title}
                    className="rounded-base border border-line2 p-4 backdrop-blur-sm"
                  style={{ background: "color-mix(in srgb, var(--bg-1) 85%, transparent)" }}
                  >
                    <p
                      aria-hidden="true"
                      className="font-mono text-caption tabular-nums text-accent"
                    >
                      {step.step}
                    </p>
                    <StepIcon
                      className="mt-2 h-5 w-5 text-accent"
                      aria-hidden="true"
                    />
                    <h3 className="mt-2 font-display text-body font-semibold text-text1">
                      {step.title}
                    </h3>
                    <p className="mt-1 text-caption leading-relaxed text-text2">
                      {step.description}
                    </p>
                    {index < METHOD.length - 1 && (
                      <span
                        aria-hidden="true"
                        className="mt-3 hidden h-[2px] w-full bg-gradient-to-r from-accent/10 via-accent/40 to-accent/10 md:block"
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </Reveal>

        {/* Nota honesta */}
        <p className="mx-auto mb-8 max-w-3xl text-center text-caption text-text2">
          Orçamento depende do escopo — você aprova antes de começar. Sem taxa
          escondida, sem surpresa na conta.
        </p>

        {/* Formulário de captura (substitui mailto — lead qualificado) */}
        <Reveal variant="slide-up" delay={0.2}>
          <div className="mx-auto mt-10 max-w-3xl">
            <LeadForm
              title="Fale sobre seu problema complexo"
              subtitle="Descreva sua necessidade e nossa equipe entra em contato com proposta e prazo."
              defaultMessage="Tenho um problema complexo que o programa pronto não cobre."
              triageTopic="servicos"
              triageLabel="Solução sob medida"
              submitLabel="Pedir proposta sob medida"
            />
            <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Button
                variant="outline"
                size="lg"
                onClick={() => scrollToSelector("#produtos")}
              >
                Ver programas prontos
              </Button>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
