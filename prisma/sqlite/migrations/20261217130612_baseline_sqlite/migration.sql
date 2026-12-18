-- CreateTable
CREATE TABLE "access_access_grants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subjectId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "access_contracts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" DATETIME,
    "endsAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "access_contract_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "contractId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "startsAt" DATETIME,
    "endsAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "access_contract_items_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "access_contracts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "access_entitlements" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "featureCode" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'BOTH',
    "origin" TEXT NOT NULL,
    "originId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "quotaValue" TEXT,
    "startsAt" DATETIME,
    "expiresAt" DATETIME,
    "graceUntil" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "access_bonus_grants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "productId" TEXT,
    "featureCode" TEXT,
    "reason" TEXT NOT NULL,
    "endsAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "grantedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "access_access_adjustments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "access_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "audit_audit_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "audit_security_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "actorId" TEXT,
    "entity" TEXT,
    "entityId" TEXT,
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "auth_user_identities" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email_norm" TEXT NOT NULL,
    "email_display" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "email_verified_at" DATETIME,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" DATETIME,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "auth_credentials" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identity_id" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "recovery_hash" TEXT,
    "recovery_expires_at" DATETIME,
    "recovery_used_at" DATETIME,
    "mfa_secret_enc" TEXT,
    "mfa_verified_at" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_credentials_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "auth_user_identities" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "auth_auth_sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identity_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "device_label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "revoked_reason" TEXT,
    "expires_at" DATETIME NOT NULL,
    "last_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_auth_sessions_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "auth_user_identities" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "auth_refresh_tokens" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "session_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "parent_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expires_at" DATETIME NOT NULL,
    "rotated_at" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_refresh_tokens_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "auth_auth_sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "auth_email_verification_tokens" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identity_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "consumed_at" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_email_verification_tokens_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "auth_user_identities" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "auth_consent_grants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identity_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "accepted_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_consent_grants_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "auth_user_identities" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "auth_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "billing_customers" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "asaasCustomerId" TEXT,
    "name" TEXT,
    "email" TEXT,
    "cpfCnpj" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "billing_subscriptions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customerId" TEXT NOT NULL,
    "asaasSubscriptionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "planRef" TEXT,
    "billingInterval" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "currentPeriodStart" DATETIME,
    "currentPeriodEnd" DATETIME,
    "canceledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_subscriptions_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "billing_customers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "billing_invoices" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "orderId" TEXT,
    "asaasInvoiceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "billingInterval" TEXT,
    "productId" TEXT,
    "planRef" TEXT,
    "promotionId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "fineCents" INTEGER NOT NULL DEFAULT 0,
    "interestCents" INTEGER NOT NULL DEFAULT 0,
    "dueDate" DATETIME NOT NULL,
    "paidAt" DATETIME,
    "idempotencyKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_invoices_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "billing_customers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "billing_invoices_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "billing_subscriptions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "billing_payments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "paidAt" DATETIME,
    "version" INTEGER NOT NULL DEFAULT 1,
    "occurredAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "billing_invoices" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "billing_refunds" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'ASAAS',
    "externalId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "idempotencyKey" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "billing_payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "billing_webhook_receipts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "type" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "payload" JSONB,
    "signature" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "billing_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "communications_email_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "correlationId" TEXT,
    "recipientHash" TEXT NOT NULL,
    "recipientMasked" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL DEFAULT 'v1',
    "resendId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "variables" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "communications_email_templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'v1',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "variables" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "communications_webhook_receipts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL DEFAULT 'resend',
    "externalId" TEXT NOT NULL,
    "emailId" TEXT,
    "type" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "communications_chat_conversations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guestToken" TEXT NOT NULL,
    "visitorName" TEXT NOT NULL,
    "visitorEmail" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'landpage',
    "triage" JSONB,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "assignee" TEXT,
    "customerId" TEXT,
    "lastMessageAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" DATETIME
);

-- CreateTable
CREATE TABLE "communications_chat_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "communications_chat_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "communications_chat_conversations" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "customers_customer_profiles" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL DEFAULT 'PF',
    "identity_id" TEXT,
    "organization_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PROSPECT',
    "name" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "vigencia_inicio" DATETIME,
    "vigencia_fim" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customers_customer_profiles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "customers_organizations" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "customers_organizations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cnpj_hash" TEXT NOT NULL,
    "cnpj_last4" TEXT NOT NULL,
    "razao_social" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "customers_organization_memberships" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organization_id" TEXT NOT NULL,
    "identity_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customers_organization_memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "customers_organizations" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "customers_consent_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identity_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "policy_hash" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "customers_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_ledger_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "kind" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_payout_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_receivables" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT,
    "customerId" TEXT,
    "invoiceId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'ASAAS',
    "externalId" TEXT,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "categoryId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVISTO',
    "version" INTEGER NOT NULL DEFAULT 1,
    "occurredAt" DATETIME,
    "dueDate" DATETIME,
    "paidAt" DATETIME,
    "receivedAt" DATETIME,
    "accountId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "finance_receivables_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "finance_financial_categories" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_receivables_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "finance_financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "finance_payables" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT,
    "refundId" TEXT,
    "paymentExternalId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'ASAAS',
    "externalId" TEXT,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "categoryId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVISTO',
    "version" INTEGER NOT NULL DEFAULT 1,
    "occurredAt" DATETIME,
    "dueDate" DATETIME,
    "paidAt" DATETIME,
    "accountId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "finance_payables_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "finance_financial_categories" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_payables_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "finance_financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "finance_finance_transactions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT,
    "accountId" TEXT,
    "categoryId" TEXT,
    "kind" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'ASAAS',
    "externalId" TEXT,
    "eventId" TEXT,
    "idempotencyKey" TEXT,
    "receivableId" TEXT,
    "payableId" TEXT,
    "occurredAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "finance_finance_transactions_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "finance_financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_finance_transactions_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "finance_financial_categories" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_finance_transactions_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "finance_receivables" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_finance_transactions_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "finance_payables" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "finance_finance_processed_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_projection_snapshots" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT,
    "scope" TEXT NOT NULL,
    "valid" BOOLEAN NOT NULL DEFAULT true,
    "computedAt" DATETIME,
    "invalidatedAt" DATETIME,
    "ref_date" TEXT,
    "premises_hash" TEXT,
    "tz" TEXT DEFAULT 'America/Sao_Paulo',
    "period_start" DATETIME,
    "period_end" DATETIME,
    "payload" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME
);

-- CreateTable
CREATE TABLE "finance_financial_categories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT,
    "type" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_financial_accounts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT,
    "type" TEXT NOT NULL,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_finance_outbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "orgId" TEXT,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "finance_finance_automation_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "idempotencyKey" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payableId" TEXT,
    "receivableId" TEXT,
    "barcodeMasked" TEXT,
    "scheduleDate" DATETIME,
    "provider" TEXT NOT NULL DEFAULT 'ASAAS',
    "externalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "finance_finance_automation_jobs_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "finance_payables" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "finance_finance_automation_jobs_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "finance_receivables" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "finance_finance_notifications" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'INFO',
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "licensing_licenses" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "planId" TEXT,
    "contractItemId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'monthly',
    "key_hash" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_last4" TEXT NOT NULL,
    "key_enc" TEXT,
    "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startsAt" DATETIME,
    "expiresAt" DATETIME,
    "graceUntil" DATETIME,
    "ownerLabel" TEXT,
    "tokenVersion" INTEGER NOT NULL DEFAULT 1,
    "maxDevices" INTEGER NOT NULL DEFAULT 3,
    "features" JSONB,
    "promotionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending_payment',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "licensing_license_devices" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "licenseId" TEXT NOT NULL,
    "device_hash" TEXT NOT NULL,
    "device_label_enc" TEXT,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_hint" TEXT,
    "ip_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "cloned_suspect" BOOLEAN NOT NULL DEFAULT false,
    "cloned_evidence" JSONB,
    "rotated_to" TEXT,
    "rotate_expires_at" DATETIME,
    "last_ctr" INTEGER,
    "last_country" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "licensing_license_devices_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licensing_licenses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "licensing_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "licensing_promotions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'BONUS',
    "promoCode" TEXT NOT NULL,
    "keyBasePrefix" TEXT,
    "keyBaseHash" TEXT,
    "discountPercent" INTEGER NOT NULL DEFAULT 0,
    "influencerName" TEXT,
    "influencerPlatformUrl" TEXT,
    "influencerSource" TEXT,
    "commissionPercent" INTEGER NOT NULL DEFAULT 0,
    "expiresInHours" INTEGER,
    "maxDevices" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "licensing_promotion_activations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "promotionId" TEXT NOT NULL,
    "licenseId" TEXT,
    "customerId" TEXT,
    "keyHash" TEXT,
    "keyMasked" TEXT,
    "amountPaidCents" INTEGER NOT NULL DEFAULT 0,
    "commissionCents" INTEGER NOT NULL DEFAULT 0,
    "commissionStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "activatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "licensing_promotion_activations_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "licensing_promotions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "products_products" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "machines_allowed" INTEGER NOT NULL DEFAULT 3,
    "platforms" JSONB NOT NULL DEFAULT [],
    "delivery_mode" TEXT NOT NULL DEFAULT 'OFFLINE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "products_product_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "changelog" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "products_product_versions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products_products" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "products_features" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "kind" TEXT NOT NULL,
    "unit" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'BOTH',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "products_product_plans" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "billingInterval" TEXT NOT NULL,
    "validFrom" DATETIME NOT NULL,
    "validTo" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "supersededBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "products_product_plans_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products_products" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "products_product_plans_supersededBy_fkey" FOREIGN KEY ("supersededBy") REFERENCES "products_product_plans" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "products_plan_features" (
    "planId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "value" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("planId", "featureId"),
    CONSTRAINT "products_plan_features_planId_fkey" FOREIGN KEY ("planId") REFERENCES "products_product_plans" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "products_plan_features_featureId_fkey" FOREIGN KEY ("featureId") REFERENCES "products_features" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "products_product_images" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "product_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "products_product_images_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products_products" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "products_outbox_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "aggregate" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "access_access_grants_subjectId_orgId_role_key" ON "access_access_grants"("subjectId", "orgId", "role");

-- CreateIndex
CREATE INDEX "access_contracts_ownerType_ownerId_idx" ON "access_contracts"("ownerType", "ownerId");

-- CreateIndex
CREATE INDEX "access_contracts_status_idx" ON "access_contracts"("status");

-- CreateIndex
CREATE INDEX "access_contract_items_contractId_idx" ON "access_contract_items"("contractId");

-- CreateIndex
CREATE INDEX "access_contract_items_status_idx" ON "access_contract_items"("status");

-- CreateIndex
CREATE INDEX "access_entitlements_ownerId_status_idx" ON "access_entitlements"("ownerId", "status");

-- CreateIndex
CREATE INDEX "access_entitlements_status_expiresAt_idx" ON "access_entitlements"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "access_idx_entitlements_lookup" ON "access_entitlements"("ownerId", "productId", "featureCode");

-- CreateIndex
CREATE UNIQUE INDEX "access_entitlements_ownerType_ownerId_productId_featureCode_origin_originId_key" ON "access_entitlements"("ownerType", "ownerId", "productId", "featureCode", "origin", "originId");

-- CreateIndex
CREATE INDEX "access_bonus_grants_ownerId_status_idx" ON "access_bonus_grants"("ownerId", "status");

-- CreateIndex
CREATE INDEX "access_access_adjustments_targetType_targetId_idx" ON "access_access_adjustments"("targetType", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "access_outbox_events_eventId_key" ON "access_outbox_events"("eventId");

-- CreateIndex
CREATE INDEX "audit_security_events_type_createdAt_idx" ON "audit_security_events"("type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "auth_user_identities_email_norm_key" ON "auth_user_identities"("email_norm");

-- CreateIndex
CREATE UNIQUE INDEX "auth_credentials_identity_id_key" ON "auth_credentials"("identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_credentials_recovery_hash_key" ON "auth_credentials"("recovery_hash");

-- CreateIndex
CREATE INDEX "auth_auth_sessions_identity_id_status_idx" ON "auth_auth_sessions"("identity_id", "status");

-- CreateIndex
CREATE INDEX "auth_auth_sessions_family_id_idx" ON "auth_auth_sessions"("family_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_refresh_tokens_token_hash_key" ON "auth_refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "auth_refresh_tokens_family_id_status_idx" ON "auth_refresh_tokens"("family_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "auth_email_verification_tokens_token_hash_key" ON "auth_email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "auth_email_verification_tokens_identity_id_idx" ON "auth_email_verification_tokens"("identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_consent_grants_identity_id_type_version_key" ON "auth_consent_grants"("identity_id", "type", "version");

-- CreateIndex
CREATE UNIQUE INDEX "auth_outbox_events_eventId_key" ON "auth_outbox_events"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_customers_userId_key" ON "billing_customers"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_customers_asaasCustomerId_key" ON "billing_customers"("asaasCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_subscriptions_asaasSubscriptionId_key" ON "billing_subscriptions"("asaasSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_subscriptions_idempotencyKey_key" ON "billing_subscriptions"("idempotencyKey");

-- CreateIndex
CREATE INDEX "billing_subscriptions_customerId_idx" ON "billing_subscriptions"("customerId");

-- CreateIndex
CREATE INDEX "billing_subscriptions_status_idx" ON "billing_subscriptions"("status");

-- CreateIndex
CREATE UNIQUE INDEX "billing_invoices_number_key" ON "billing_invoices"("number");

-- CreateIndex
CREATE UNIQUE INDEX "billing_invoices_orderId_key" ON "billing_invoices"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_invoices_asaasInvoiceId_key" ON "billing_invoices"("asaasInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_invoices_idempotencyKey_key" ON "billing_invoices"("idempotencyKey");

-- CreateIndex
CREATE INDEX "billing_invoices_customerId_idx" ON "billing_invoices"("customerId");

-- CreateIndex
CREATE INDEX "billing_invoices_status_idx" ON "billing_invoices"("status");

-- CreateIndex
CREATE UNIQUE INDEX "billing_payments_idempotencyKey_key" ON "billing_payments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "billing_payments_invoiceId_idx" ON "billing_payments"("invoiceId");

-- CreateIndex
CREATE INDEX "billing_payments_status_idx" ON "billing_payments"("status");

-- CreateIndex
CREATE UNIQUE INDEX "billing_payments_provider_externalId_key" ON "billing_payments"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_refunds_idempotencyKey_key" ON "billing_refunds"("idempotencyKey");

-- CreateIndex
CREATE INDEX "billing_refunds_paymentId_idx" ON "billing_refunds"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_refunds_provider_externalId_key" ON "billing_refunds"("provider", "externalId");

-- CreateIndex
CREATE INDEX "billing_webhook_receipts_status_idx" ON "billing_webhook_receipts"("status");

-- CreateIndex
CREATE UNIQUE INDEX "billing_webhook_receipts_provider_externalId_key" ON "billing_webhook_receipts"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_outbox_events_eventId_key" ON "billing_outbox_events"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "communications_email_messages_eventId_key" ON "communications_email_messages"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "communications_email_messages_resendId_key" ON "communications_email_messages"("resendId");

-- CreateIndex
CREATE INDEX "communications_email_messages_status_idx" ON "communications_email_messages"("status");

-- CreateIndex
CREATE INDEX "communications_email_messages_recipientHash_idx" ON "communications_email_messages"("recipientHash");

-- CreateIndex
CREATE INDEX "communications_email_messages_template_templateVersion_idx" ON "communications_email_messages"("template", "templateVersion");

-- CreateIndex
CREATE UNIQUE INDEX "communications_email_templates_name_version_key" ON "communications_email_templates"("name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "communications_webhook_receipts_externalId_key" ON "communications_webhook_receipts"("externalId");

-- CreateIndex
CREATE UNIQUE INDEX "communications_chat_conversations_guestToken_key" ON "communications_chat_conversations"("guestToken");

-- CreateIndex
CREATE INDEX "communications_chat_conversations_status_idx" ON "communications_chat_conversations"("status");

-- CreateIndex
CREATE INDEX "communications_chat_conversations_lastMessageAt_idx" ON "communications_chat_conversations"("lastMessageAt");

-- CreateIndex
CREATE INDEX "communications_chat_conversations_archivedAt_idx" ON "communications_chat_conversations"("archivedAt");

-- CreateIndex
CREATE INDEX "communications_chat_messages_conversationId_createdAt_idx" ON "communications_chat_messages"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "customers_customer_profiles_identity_id_key" ON "customers_customer_profiles"("identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_customer_profiles_organization_id_key" ON "customers_customer_profiles"("organization_id");

-- CreateIndex
CREATE INDEX "customers_customer_profiles_status_idx" ON "customers_customer_profiles"("status");

-- CreateIndex
CREATE UNIQUE INDEX "customers_organizations_cnpj_hash_key" ON "customers_organizations"("cnpj_hash");

-- CreateIndex
CREATE INDEX "customers_organization_memberships_identity_id_idx" ON "customers_organization_memberships"("identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_organization_memberships_organization_id_identity_id_key" ON "customers_organization_memberships"("organization_id", "identity_id");

-- CreateIndex
CREATE INDEX "customers_consent_records_identity_id_idx" ON "customers_consent_records"("identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_consent_records_identity_id_purpose_version_key" ON "customers_consent_records"("identity_id", "purpose", "version");

-- CreateIndex
CREATE UNIQUE INDEX "customers_outbox_events_eventId_key" ON "customers_outbox_events"("eventId");

-- CreateIndex
CREATE INDEX "finance_receivables_customerId_idx" ON "finance_receivables"("customerId");

-- CreateIndex
CREATE INDEX "finance_receivables_orgId_idx" ON "finance_receivables"("orgId");

-- CreateIndex
CREATE INDEX "finance_receivables_status_idx" ON "finance_receivables"("status");

-- CreateIndex
CREATE INDEX "finance_receivables_orgId_status_idx" ON "finance_receivables"("orgId", "status");

-- CreateIndex
CREATE INDEX "finance_receivables_orgId_dueDate_idx" ON "finance_receivables"("orgId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "finance_receivables_provider_externalId_key" ON "finance_receivables"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_receivables_sourceType_sourceId_key" ON "finance_receivables"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "finance_payables_orgId_idx" ON "finance_payables"("orgId");

-- CreateIndex
CREATE INDEX "finance_payables_status_idx" ON "finance_payables"("status");

-- CreateIndex
CREATE INDEX "finance_payables_orgId_dueDate_idx" ON "finance_payables"("orgId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "finance_payables_provider_externalId_key" ON "finance_payables"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_payables_sourceType_sourceId_key" ON "finance_payables"("sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_transactions_eventId_key" ON "finance_finance_transactions"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_transactions_idempotencyKey_key" ON "finance_finance_transactions"("idempotencyKey");

-- CreateIndex
CREATE INDEX "finance_finance_transactions_kind_idx" ON "finance_finance_transactions"("kind");

-- CreateIndex
CREATE INDEX "finance_finance_transactions_orgId_occurredAt_idx" ON "finance_finance_transactions"("orgId", "occurredAt");

-- CreateIndex
CREATE INDEX "finance_finance_transactions_accountId_idx" ON "finance_finance_transactions"("accountId");

-- CreateIndex
CREATE INDEX "finance_finance_transactions_receivableId_idx" ON "finance_finance_transactions"("receivableId");

-- CreateIndex
CREATE INDEX "finance_finance_transactions_payableId_idx" ON "finance_finance_transactions"("payableId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_transactions_provider_externalId_key" ON "finance_finance_transactions"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_processed_events_eventId_key" ON "finance_finance_processed_events"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_outbox_events_eventId_key" ON "finance_outbox_events"("eventId");

-- CreateIndex
CREATE INDEX "finance_projection_snapshots_orgId_scope_idx" ON "finance_projection_snapshots"("orgId", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "finance_projection_snapshots_scope_ref_date_premises_hash_key" ON "finance_projection_snapshots"("scope", "ref_date", "premises_hash");

-- CreateIndex
CREATE UNIQUE INDEX "finance_projection_snapshots_orgId_scope_ref_date_premises_hash_key" ON "finance_projection_snapshots"("orgId", "scope", "ref_date", "premises_hash");

-- CreateIndex
CREATE INDEX "finance_financial_categories_orgId_idx" ON "finance_financial_categories"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_financial_categories_orgId_code_key" ON "finance_financial_categories"("orgId", "code");

-- CreateIndex
CREATE INDEX "finance_financial_accounts_orgId_idx" ON "finance_financial_accounts"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_financial_accounts_orgId_code_key" ON "finance_financial_accounts"("orgId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_outbox_eventId_key" ON "finance_finance_outbox"("eventId");

-- CreateIndex
CREATE INDEX "finance_finance_outbox_published_idx" ON "finance_finance_outbox"("published");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_automation_jobs_idempotencyKey_key" ON "finance_finance_automation_jobs"("idempotencyKey");

-- CreateIndex
CREATE INDEX "finance_finance_automation_jobs_orgId_payableId_idx" ON "finance_finance_automation_jobs"("orgId", "payableId");

-- CreateIndex
CREATE INDEX "finance_finance_automation_jobs_orgId_receivableId_idx" ON "finance_finance_automation_jobs"("orgId", "receivableId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_finance_notifications_eventId_key" ON "finance_finance_notifications"("eventId");

-- CreateIndex
CREATE INDEX "finance_finance_notifications_orgId_createdAt_idx" ON "finance_finance_notifications"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "finance_finance_notifications_orgId_read_idx" ON "finance_finance_notifications"("orgId", "read");

-- CreateIndex
CREATE UNIQUE INDEX "licensing_licenses_key_hash_key" ON "licensing_licenses"("key_hash");

-- CreateIndex
CREATE INDEX "licensing_licenses_ownerType_ownerId_idx" ON "licensing_licenses"("ownerType", "ownerId");

-- CreateIndex
CREATE INDEX "licensing_licenses_status_idx" ON "licensing_licenses"("status");

-- CreateIndex
CREATE INDEX "licensing_licenses_status_expiresAt_idx" ON "licensing_licenses"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "licensing_license_devices_licenseId_device_hash_key" ON "licensing_license_devices"("licenseId", "device_hash");

-- CreateIndex
CREATE UNIQUE INDEX "licensing_outbox_events_eventId_key" ON "licensing_outbox_events"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "licensing_promotions_promoCode_key" ON "licensing_promotions"("promoCode");

-- CreateIndex
CREATE INDEX "licensing_promotions_productId_status_idx" ON "licensing_promotions"("productId", "status");

-- CreateIndex
CREATE INDEX "licensing_promotion_activations_promotionId_idx" ON "licensing_promotion_activations"("promotionId");

-- CreateIndex
CREATE INDEX "licensing_promotion_activations_customerId_idx" ON "licensing_promotion_activations"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "products_products_code_key" ON "products_products"("code");

-- CreateIndex
CREATE UNIQUE INDEX "products_products_slug_key" ON "products_products"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "products_product_versions_productId_version_key" ON "products_product_versions"("productId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "products_features_code_key" ON "products_features"("code");

-- CreateIndex
CREATE INDEX "products_product_plans_productId_status_idx" ON "products_product_plans"("productId", "status");

-- CreateIndex
CREATE INDEX "products_product_plans_status_validFrom_idx" ON "products_product_plans"("status", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "products_product_plans_code_validFrom_key" ON "products_product_plans"("code", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "products_product_images_filename_key" ON "products_product_images"("filename");

-- CreateIndex
CREATE INDEX "products_product_images_product_id_idx" ON "products_product_images"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "products_outbox_events_eventId_key" ON "products_outbox_events"("eventId");
