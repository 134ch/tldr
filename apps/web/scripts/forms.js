// TLDR Provisioning & GDPR Form Logic (Pure Vanilla JS)
(function () {
  "use strict";

  const FREE_DOMAINS = new Set([
    "gmail.com",
    "googlemail.com",
    "yahoo.com",
    "outlook.com",
    "hotmail.com",
    "icloud.com",
    "proton.me",
    "protonmail.com"
  ]);

  function slugify(text) {
    return (
      String(text || "workspace")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "tldr-workspace"
    );
  }

  function downloadJson(filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- Cloud / Enterprise Provisioning Form (access.html) ---
  const provForm = document.getElementById("provisioning-form");
  if (provForm) {
    const tabCloud = document.getElementById("tab-tier-cloud");
    const tabEnt = document.getElementById("tab-tier-enterprise");
    const tierInput = document.getElementById("acc-tier-value");
    const emailInput = document.getElementById("acc-email");
    const emailWarn = document.getElementById("email-domain-warning");
    const orgInput = document.getElementById("acc-org");
    const regionSelect = document.getElementById("acc-region");
    const volumeSelect = document.getElementById("acc-volume");
    const gdprAck = document.getElementById("acc-gdpr-ack");
    const errBox = document.getElementById("provisioning-error");
    const resultCard = document.getElementById("provisioning-result");
    const resSlug = document.getElementById("res-slug");
    const resCliCmd = document.getElementById("res-cli-cmd");
    const resRegionTag = document.getElementById("res-region-tag");
    const resJson = document.getElementById("res-json-preview");
    const btnDownload = document.getElementById("btn-download-manifest");
    const btnCopyCli = document.getElementById("btn-copy-manifest-cli");

    let latestManifest = null;

    function checkEmailDomain() {
      const val = (emailInput.value || "").trim().toLowerCase();
      const domain = val.split("@")[1] || "";
      const isEnt = tierInput.value === "enterprise";
      emailWarn.classList.toggle("hidden", !(isEnt && domain && FREE_DOMAINS.has(domain)));
    }

    function setTier(tier) {
      const activeTier = tier === "enterprise" ? "enterprise" : "cloud";
      tierInput.value = activeTier;
      tabCloud.classList.toggle("is-active", activeTier === "cloud");
      tabCloud.setAttribute("aria-selected", String(activeTier === "cloud"));
      tabEnt.classList.toggle("is-active", activeTier === "enterprise");
      tabEnt.setAttribute("aria-selected", String(activeTier === "enterprise"));

      if (activeTier === "enterprise") {
        regionSelect.value = "vpc-nim";
        volumeSelect.value = "enterprise";
      } else {
        regionSelect.value = "weur";
        volumeSelect.value = "starter";
      }
      checkEmailDomain();
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("tier") === "enterprise") {
      setTier("enterprise");
    } else {
      setTier("cloud");
    }

    tabCloud.addEventListener("click", () => setTier("cloud"));
    tabEnt.addEventListener("click", () => setTier("enterprise"));
    emailInput.addEventListener("input", checkEmailDomain);

    provForm.addEventListener("submit", (e) => {
      e.preventDefault();
      errBox.classList.add("hidden");

      const org = orgInput.value.trim();
      const email = emailInput.value.trim();
      const channels = Array.from(provForm.querySelectorAll('input[name="channels"]:checked')).map((c) => c.value);

      if (!org) {
        errBox.textContent = "Please enter an organization name or GitHub owner handle.";
        errBox.classList.remove("hidden");
        orgInput.focus();
        return;
      }
      if (!email || !email.includes("@")) {
        errBox.textContent = "Please enter a valid work or domain email address.";
        errBox.classList.remove("hidden");
        emailInput.focus();
        return;
      }
      if (channels.length === 0) {
        errBox.textContent = "Select at least one target surface or channel.";
        errBox.classList.remove("hidden");
        return;
      }
      if (!gdprAck.checked) {
        errBox.textContent = "Confirm the GDPR zero-audio-retention acknowledgment to generate the workspace manifest.";
        errBox.classList.remove("hidden");
        gdprAck.focus();
        return;
      }

      const workspaceSlug = slugify(org);
      const createdAt = new Date().toISOString();
      latestManifest = {
        schema: "tldr.config/v1",
        workspace: workspaceSlug,
        tier: tierInput.value,
        contact_email: email,
        residency_region: regionSelect.value,
        estimated_volume: volumeSelect.value,
        enabled_surfaces: channels,
        privacy: {
          raw_audio_persisted_bytes: 0,
          ephemeral_lock_purge_on_commit: true,
          model_training_opt_out: true
        },
        created_at: createdAt
      };

      try {
        localStorage.setItem("tldr_provisioning_manifest_v1", JSON.stringify(latestManifest));
      } catch (_) {}

      const cliBootstrap = `npx @134ch/tldr connect --workspace ${workspaceSlug} --region ${regionSelect.value} --channels ${channels.join(",")}`;
      resSlug.textContent = workspaceSlug;
      resCliCmd.textContent = cliBootstrap;
      resRegionTag.textContent = `Region: ${regionSelect.value}`;
      resJson.textContent = JSON.stringify(latestManifest, null, 2);
      resultCard.classList.remove("hidden");
      resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });

    btnDownload.addEventListener("click", () => {
      if (latestManifest) {
        downloadJson(`tldr-${latestManifest.workspace}-config.json`, latestManifest);
      }
    });

    btnCopyCli.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(resCliCmd.textContent);
        btnCopyCli.textContent = "Copied";
        setTimeout(() => (btnCopyCli.textContent = "Copy"), 1400);
      } catch (_) {}
    });
  }

  // --- GDPR DPA & Art. 17 Erasure Form (gdpr.html) ---
  const gdprForm = document.getElementById("gdpr-request-form");
  if (gdprForm) {
    const reqType = document.getElementById("gdpr-req-type");
    const company = document.getElementById("gdpr-company");
    const email = document.getElementById("gdpr-email");
    const jurisdiction = document.getElementById("gdpr-jurisdiction");
    const notes = document.getElementById("gdpr-notes");
    const errBox = document.getElementById("gdpr-error");
    const receiptCard = document.getElementById("gdpr-receipt");
    const receiptIdEl = document.getElementById("gdpr-receipt-id");
    const receiptJsonEl = document.getElementById("gdpr-receipt-json");
    const btnDownload = document.getElementById("btn-download-gdpr");

    let latestReceipt = null;

    gdprForm.addEventListener("submit", (e) => {
      e.preventDefault();
      errBox.classList.add("hidden");

      const compVal = company.value.trim();
      const emailVal = email.value.trim();
      if (!compVal) {
        errBox.textContent = "Enter your legal entity or workspace name.";
        errBox.classList.remove("hidden");
        company.focus();
        return;
      }
      if (!emailVal || !emailVal.includes("@")) {
        errBox.textContent = "Enter a valid DPO or legal contact email.";
        errBox.classList.remove("hidden");
        email.focus();
        return;
      }

      const id = "GDPR-" + Date.now().toString(36).toUpperCase();
      latestReceipt = {
        receipt_id: id,
        request_type: reqType.value,
        entity: compVal,
        contact_email: emailVal,
        jurisdiction: jurisdiction.value,
        notes: notes.value.trim() || null,
        protocol_guarantees: {
          audio_bytes_persisted: 0,
          lock_media_auto_purged_on_commit: true,
          zero_foundation_model_training: true
        },
        submitted_at: new Date().toISOString(),
        sla_deadline_days: 30
      };

      try {
        localStorage.setItem("tldr_gdpr_receipt_v1", JSON.stringify(latestReceipt));
      } catch (_) {}

      receiptIdEl.textContent = id;
      receiptJsonEl.textContent = JSON.stringify(latestReceipt, null, 2);
      receiptCard.classList.remove("hidden");
      receiptCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });

    btnDownload.addEventListener("click", () => {
      if (latestReceipt) {
        downloadJson(`${latestReceipt.receipt_id}.json`, latestReceipt);
      }
    });
  }
})();
