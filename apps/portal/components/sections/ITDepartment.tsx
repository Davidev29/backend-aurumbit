"use client";

import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "framer-motion";
import { Reveal } from "@/components/motion";
import { scrollToSelector } from "@/lib/scroll";
import { Button, GoldIcon, SectionHeading } from "@/components/ui";
import { LeadForm } from "@/components/leads/LeadForm";
import {
  Headphones,
  ShieldCheck,
  FileText,
  Lock,
  Eye,
  Server,
  RefreshCw,
  Users,
  ArrowRight,
  Check,
} from "lucide-react";
import { cn } from "@/lib/utils";

const EASE = [0.16, 1, 0.3, 1] as const;

const PILLARS = [
  {
    icon: FileText,
    title: "Descrição clara",
    description:
      "O que fazemos, o que não fazemos e o escopo de cada operação ficam escritos antes de começar. Sem ambiguidade.",
  },
  {
    icon: Eye,
    title: "Transparência",
    description:
      "Preço fechado, prazo combinado e relatório do que foi feito. Você acompanha cada etapa e sabe onde está seu dinheiro.",
  },
  {
    icon: Lock,
    title: "Confidencialidade",
    description:
      "Seus dados e os dos seus clientes ficam protegidos: acesso só para quem você autorizar, registros de uso e práticas alinhadas à LGPD.",
  },
] as const;

const COVERAGE = [
  "Suporte técnico em português",
  "Manutenção e atualizações",
  "Segurança e controle de acesso",
  "Backup e recuperação de dados",
  "Monitoramento da operação",
  "Treino da equipe",
] as const;

const METHOD = [
  {
    icon: Headphones,
    step: "01",
    title: "Conversa inicial",
    description: "Entendemos como sua empresa funciona hoje e o que precisa de TI.",
  },
  {
    icon: FileText,
    step: "02",
    title: "Proposta clara",
    description: "Escopo, preço e prazo fechados por escrito — você aprova antes de começar.",
  },
  {
    icon: Server,
    step: "03",
    title: "Assumimos a operação",
    description: "Entramos no dia a dia com acompanhamento, sem parar seu atendimento.",
  },
  {
    icon: RefreshCw,
    step: "04",
    title: "Melhoria contínua",
    description: "Ajustes, atualizações e suporte contínuo, com gente de verdade.",
  },
] as const;

export function ITDepartmentSection() {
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
      const progress = (vh - rect.top) / (vh + rect.height);
      const clamped = Math.max(0, Math.min(1, progress));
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
      id="ti-terceirizado"
      className="section-py relative overflow-hidden bg-bg0"
      aria-labelledby="ti-title"
    >
      {/* vídeo de fundo (loop infinito) + parallax */}
      <video
        ref={videoRef}
        className="pointer-events-none absolute left-0 top-[-15%] h-[130%] w-full object-cover opacity-50 will-change-transform"
        autoPlay={!reduce}
        muted
        loop={!reduce}
        playsInline
        preload="none"
        poster="/videos/secao-setor-ti-poster.jpg"
        aria-hidden="true"
      >
        <source src="/videos/secao-setor-ti.webm" type="video/webm" />
        <source src="/videos/secao-setor-ti.mp4" type="video/mp4" />
      </video>

      {/* camada de glass fino — sensação de sobreposição */}
      <div
        className="pointer-events-none absolute inset-0 bg-bg0/60 backdrop-blur-[6px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-bg0/30 via-transparent to-bg0/60"
        aria-hidden="true"
      />

      {/* glow sutil */}
      <div
        className="pointer-events-none absolute left-1/2 top-0 h-[600px] w-[800px] -translate-x-1/2 rounded-full bg-gradient-gold-radial opacity-20 blur-3xl"
        aria-hidden="true"
      />

      <div className="container-portal relative z-10">
        <SectionHeading
          id="ti-title"
          eyebrow="Setor de TI terceirizado"
          title={
            <>
              Precisa de um setor de TI?{" "}
              <span className="text-accent">A gente pode ser o seu.</span>
            </>
          }
          subtitle="Quando a empresa não tem (ou não quer manter) um time de TI próprio, a AurumBit assume: descrição clara do que fazemos, transparência no que custa e confidencialidade em cada operação."
        />

        {/* Pilares: descrição, transparência, confidencialidade */}
        <Reveal variant="slide-up" delay={0}>
          <div className="mx-auto mb-10 grid max-w-6xl gap-4 sm:gap-5 md:mb-12 md:grid-cols-3">
            {PILLARS.map((pillar, index) => {
              const PillarIcon = pillar.icon;
              return (
                <motion.article
                  key={pillar.title}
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
                    <GoldIcon icon={PillarIcon} size="md" variant="soft" />
                    <span className="inline-flex items-center justify-center rounded-lg bg-accent-soft px-2.5 py-1 font-display text-section font-extrabold text-accent transition-colors group-hover:bg-accent/15">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <h3 className="mb-2 font-display text-title-page font-bold text-text1">
                    {pillar.title}
                  </h3>
                  <p className="text-body leading-relaxed text-text2">
                    {pillar.description}
                  </p>
                </motion.article>
              );
            })}
          </div>
        </Reveal>

        {/* O que assumimos */}
        <Reveal variant="slide-up" delay={0.1}>
          <div className="mx-auto mb-8 max-w-5xl">
            <p className="mb-4 text-center font-mono text-caption text-accent">
              O que a gente assume no seu lugar
            </p>
            <ul
              className="grid gap-2 sm:grid-cols-2 md:grid-cols-3"
              role="list"
              aria-label="Cobertura do setor de TI terceirizado"
            >
              {COVERAGE.map((item) => (
                <li
                  key={item}
                  className="flex items-center gap-2 rounded-base border border-line2 px-4 py-3 backdrop-blur-sm"
                  style={{ background: "color-mix(in srgb, var(--bg-1) 85%, transparent)" }}
                >
                  <Check
                    className="h-4 w-4 flex-shrink-0 text-ok"
                    aria-hidden="true"
                  />
                  <span className="text-body text-text1">{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </Reveal>

        {/* Método */}
        <Reveal variant="slide-up" delay={0.15}>
          <div className="mx-auto mb-8 max-w-5xl">
            <p className="mb-4 text-center font-mono text-caption text-accent">
              Como funciona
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
          O escopo e o preço ficam fechados por escrito antes de começar — você
          aprova, acompanha e pode sair quando quiser.
        </p>

        {/* Formulário de captura */}
        <Reveal variant="slide-up" delay={0.2}>
          <div className="mx-auto mt-10 max-w-3xl">
            <LeadForm
              title="Conversar sobre meu setor de TI"
              subtitle="Descreva sua necessidade e nossa equipe entra em contato com proposta e prazo."
              defaultMessage="Tenho interesse em terceirizar o setor de TI da minha empresa."
              triageTopic="ti-terceirizado"
              triageLabel="Setor de TI terceirizado"
              submitLabel="Pedir proposta de TI"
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
