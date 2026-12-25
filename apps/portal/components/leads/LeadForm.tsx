"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { SendHorizonal, Check, Loader2, MessageCircle } from "lucide-react";

interface LeadFormProps {
  /** Título curto acima do formulário. */
  title?: string;
  /** Subtítulo explicativo. */
  subtitle?: string;
  /** Mensagem pré-preenchida (intenção). */
  defaultMessage?: string;
  /** Tópico de triagem enviado ao backend. */
  triageTopic?: string;
  triageLabel?: string;
  /** Origem (landpage, etc.). */
  origin?: "landpage" | "portal";
  /** Label do botão de envio. */
  submitLabel?: string;
  /** Compacto (sem título/subtítulo). */
  compact?: boolean;
  className?: string;
}

type Status = "idle" | "submitting" | "success" | "error";

/**
 * Formulário curto de captura de lead.
 * Envia para /api/support/conversations (BFF) e cria uma conversa de atendimento
 * com a intenção do visitante — lead qualificado, sem fricção de e-mail.
 */
export function LeadForm({
  title,
  subtitle,
  defaultMessage = "",
  triageTopic,
  triageLabel,
  origin = "landpage",
  submitLabel = "Enviar e falar com a equipe",
  compact = false,
  className,
}: LeadFormProps) {
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [message, setMessage] = useState(defaultMessage);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);

  const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
  const isPhone = (v: string) => /^[\d\s()+-]{8,}$/.test(v.trim());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (status === "submitting") return;
    if (!name.trim() || !contact.trim()) {
      setError("Preencha nome e contato.");
      return;
    }
    if (!isEmail(contact) && !isPhone(contact)) {
      setError("Informe um e-mail ou WhatsApp válido.");
      return;
    }
    setStatus("submitting");
    setError(null);
    try {
      const res = await fetch("/api/support/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitorName: name.trim(),
          visitorEmail: isEmail(contact) ? contact.trim() : undefined,
          origin,
          triage:
            triageTopic && triageLabel
              ? { topic: triageTopic, label: triageLabel }
              : null,
          firstMessage: `${message.trim()}${isPhone(contact) && !isEmail(contact) ? `\n\nWhatsApp: ${contact.trim()}` : ""}`,
        }),
      });
      if (!res.ok) throw new Error("Falha ao enviar");
      setStatus("success");
    } catch {
      setStatus("error");
      setError("Não foi possível enviar. Tente novamente ou fale pelo chat.");
    }
  };

  if (status === "success") {
    return (
      <div
        className={cn(
          "rounded-base border border-ok/30 bg-ok-soft p-5 text-center",
          className
        )}
        role="status"
        aria-live="polite"
      >
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-ok/15">
          <Check className="h-5 w-5 text-ok" aria-hidden="true" />
        </div>
        <p className="font-display text-headline font-semibold text-text1">
          Recebido! Nossa equipe vai entrar em contato.
        </p>
        <p className="mt-1 text-caption text-text2">
          Você também pode continuar a conversa pelo chat no canto da tela.
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className={cn("space-y-3", className)}
      noValidate
    >
      {!compact && title && (
        <div className="mb-2">
          <p className="font-display text-headline font-semibold text-text1">{title}</p>
          {subtitle && (
            <p className="mt-1 text-caption text-text2">{subtitle}</p>
          )}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-caption font-medium text-text2">Nome</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Seu nome"
            className="w-full rounded-base border border-line2 bg-bg1 px-3 py-2.5 text-body text-text1 placeholder:text-text3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-caption font-medium text-text2">E-mail ou WhatsApp</span>
          <input
            type="text"
            required
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder="voce@empresa.com ou (11) 99999-9999"
            className="w-full rounded-base border border-line2 bg-bg1 px-3 py-2.5 text-body text-text1 placeholder:text-text3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-caption font-medium text-text2">Como podemos ajudar?</span>
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={3}
          placeholder="Descreva sua necessidade em uma linha"
          className="w-full resize-none rounded-base border border-line2 bg-bg1 px-3 py-2.5 text-body text-text1 placeholder:text-text3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
        />
      </label>
      {error && (
        <p className="text-caption text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
        <Button
          type="submit"
          variant="primary"
          size="lg"
          disabled={status === "submitting"}
          className="inline-flex items-center justify-center gap-2"
        >
          {status === "submitting" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Enviando...
            </>
          ) : (
            <>
              {submitLabel}
              <SendHorizonal className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </Button>
        <span className="text-caption text-text3">
          Respondemos em português. Sem spam.
        </span>
      </div>
    </form>
  );
}

export default LeadForm;
