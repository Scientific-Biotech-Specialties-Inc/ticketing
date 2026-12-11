import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import NotificationModal from '@/components/NotificationModal';
import TitleCasingModal from '@/components/TitleCasingModal';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import BoundedSelect from '@/components/BoundedSelect';
import {
  getTicketFormOptions,
  createTicket,
  getCustomerTickets,
  saveTicketDraft,
  getTicketDraft,
  uploadAttachments,
  getEscalateHandoff,
} from '@/services/ticketService';
import { getSystemStatus, getFileLimitsConfig } from '@/services/configurationService';
import { normalizeCasing } from '@/utils/normalizeCasing';
import { formatProperTitleCase, needsProperCasing } from '@/utils/titleCaseUtils';
import { useAuth } from '@/context/AuthContext';
import { getMaxOpenTicketsLimit, OPEN_STATUS_SET } from '@/data/ticketLimitConfig';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { PersistentBanner } from '@/components/ui/alert-banner';
import { resolveRegisteredMachine } from '@/utils/machineMatching';
import CmsSyncBanner from '@/components/CmsSyncBanner';
import { useToast } from '@/context/ToastContext';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  ShieldAlert,
  Send,
  FileText,
  ShieldCheck,
  RefreshCw,
  Trash2,
  AlertTriangle,
} from 'lucide-react';

export default function TicketCreation() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const effectiveUser = user || JSON.parse(sessionStorage.getItem('user') || localStorage.getItem('user') || 'null');
  const customerId = effectiveUser?.client_ID || effectiveUser?.client_id || effectiveUser?.id || null;

  const [draftId, setDraftId] = useState(location.state?.draftId || null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftMessage, setDraftMessage] = useState('');
  const [existingDraftAttachments, setExistingDraftAttachments] = useState([]);
  const [showAiBackConfirm, setShowAiBackConfirm] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // { type: 'submit', finalTitle } | { type: 'draft' } | { type: 'cancel' }

  const incomingPrefill = location.state?.prefillData || null;
  const isFromAi = Boolean(
    location.state?.fromAiChat ||
    location.state?.conversationId ||
    location.state?.conversation_id ||
    location.state?.fromConversationId ||
    incomingPrefill
  );

  const [formData, setFormData] = useState({
    title: incomingPrefill?.title || incomingPrefill?.problemSummary || '',
    machine_ID: incomingPrefill?.machine_ID || '',
    problem_category_ID: incomingPrefill?.problem_category_ID || '',
    description: incomingPrefill?.description || incomingPrefill?.conversationSummary || '',
    // No priority selector on this form: leave priority unset so ticket-service applies
    // the SuperAdmin's configured Baseline Priority.
    priority_ID: '',
    origin: isFromAi ? 'ai_chatbot' : undefined,
    conversation_id: location.state?.conversationId || location.state?.conversation_id || location.state?.fromConversationId || undefined,
  });

  const handleConfirmBackWithoutSaving = useCallback(() => {
    setShowAiBackConfirm(false);
    const convId = location.state?.conversationId || location.state?.conversation_id || location.state?.fromConversationId;
    navigate('/ai-support', {
      state: {
        conversationId: convId || undefined,
        activeConversationId: convId || undefined,
      },
    });
  }, [location.state, navigate]);

  const executeCancelNavigate = useCallback(() => {
    if (draftId || location.state?.draftId) {
      navigate('/my-tickets', { state: { tab: 'drafts' } });
      return;
    }
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/customer-dashboard');
    }
  }, [location.state, draftId, navigate]);

  const handleCancelOrBack = useCallback(() => {
    if (isFromAi || incomingPrefill || location.state?.fromAiChat) {
      setShowAiBackConfirm(true);
      return;
    }
    setPendingAction({ type: 'cancel' });
  }, [isFromAi, incomingPrefill, location.state]);

  // Helper to resolve machine ID from options given ID or name/model
  const resolveMachineId = useCallback((val, machineList) => {
    if (!val || !machineList || !machineList.length) return '';
    const numericVal = Number(val);
    if (!isNaN(numericVal) && numericVal > 0) {
      const exists = machineList.some((m) => Number(m.machine_ID) === numericVal);
      if (exists) return numericVal;
    }
    const search = String(val).trim().toLowerCase();
    if (!search) return '';
    const matched = machineList.find((m) => {
      const name = (m.machine_name || '').toLowerCase();
      const model = (m.model || '').toLowerCase();
      const brand = (m.brand || '').toLowerCase();
      const serial = (m.serial_number || '').toLowerCase();
      return (
        name === search ||
        model === search ||
        (name && search.includes(name)) ||
        (model && search.includes(model)) ||
        (brand && search.includes(brand)) ||
        (serial && search.includes(serial))
      );
    });
    return matched ? matched.machine_ID : '';
  }, []);

  const [options, setOptions] = useState({
    equipment_options: [],
    category_options: [],
    machines: [],
    problem_categories: [],
    ticket_priorities: [],
  });
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [error, setError] = useState('');
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState('');
  // Upload limits are owned by the superadmin (configuration-service). These defaults
  // only apply until the live config loads or if it cannot be fetched.
  const [fileLimits, setFileLimits] = useState({
    maxFileSizeMB: 15,
    maxFileCount: 5,
    allowedFileTypes: ['PDF', 'PNG', 'DOCX', 'DOC', 'JPG', 'JPEG'],
    malwareScanningEnabled: true,
  });
  const scanningOn = fileLimits.malwareScanningEnabled !== false;

  useEffect(() => {
    let active = true;
    getFileLimitsConfig()
      .then((cfg) => {
        if (!active || !cfg) return;
        setFileLimits((prev) => ({
          maxFileSizeMB: Number(cfg.maxFileSizeMB) > 0 ? Number(cfg.maxFileSizeMB) : prev.maxFileSizeMB,
          maxFileCount: Number(cfg.maxFileCount) > 0 ? Number(cfg.maxFileCount) : prev.maxFileCount,
          allowedFileTypes: Array.isArray(cfg.allowedFileTypes) && cfg.allowedFileTypes.length > 0
            ? cfg.allowedFileTypes.map((t) => String(t).toUpperCase())
            : prev.allowedFileTypes,
          // When the superadmin turns ClamAV off, uploads are not scanned, so the UI must not say they are.
          malwareScanningEnabled: cfg.malwareScanningEnabled === false ? false : true,
        }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const [successModal, setSuccessModal] = useState(false);
  const [createdTicketSummary, setCreatedTicketSummary] = useState(null);
  const [showCreatedSummaryModal, setShowCreatedSummaryModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createdTicketId, setCreatedTicketId] = useState(null);
  const [titleCasingData, setTitleCasingData] = useState(null);
  const [showTitleCasingModal, setShowTitleCasingModal] = useState(false);
  const [customerOpenCount, setCustomerOpenCount] = useState(0);
  const [systemStatus, setSystemStatus] = useState('Operational');


  const fetchCustomerOpenCount = useCallback(async () => {
    try {
      const ticketsList = await getCustomerTickets({ createdBy: customerId, limit: 100, forceRefresh: true }).catch(() => []);
      const seenIds = new Set();
      const all = [];
      for (const t of (ticketsList || [])) {
        const id = t.ticket_id || t.ticket_ID || t.id;
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        all.push(t);
      }
      const count = all.filter((t) => {
        const matchesCustomer = !t.created_by || String(t.created_by) === String(customerId);
        return !t.is_internal && matchesCustomer && OPEN_STATUS_SET.includes(t.status);
      }).length;
      setCustomerOpenCount(count);
      return count;
    } catch {
      return customerOpenCount;
    }
  }, [customerId, customerOpenCount]);

  useEffect(() => {
    fetchCustomerOpenCount();
    const handleConfigChange = () => {
      fetchCustomerOpenCount();
    };
    window.addEventListener('ticket_limit_config_changed', handleConfigChange);
    return () => window.removeEventListener('ticket_limit_config_changed', handleConfigChange);
  }, [fetchCustomerOpenCount]);

  useEffect(() => {
    getSystemStatus()
      .then((status) => setSystemStatus(status))
      .catch(() => setSystemStatus('Operational'));

    const loadOptions = async () => {
      setLoadingOptions(true);
      setError('');
      try {
        const data = await getTicketFormOptions({ forceRefresh: true });
        setOptions(data);
      } catch (err) {
        setError('Failed to load ticket configuration options. Please refresh the page.');
        console.error(err);
      } finally {
        setLoadingOptions(false);
      }
    };
    loadOptions();
  }, []);

  // Load existing draft if opened from "My Drafts"
  useEffect(() => {
    const draftIdFromNav = location.state?.draftId;
    if (draftIdFromNav) {
      getTicketDraft(draftIdFromNav)
        .then((draft) => {
          if (draft) {
            setDraftId(draft.id);
            setFormData((prev) => ({
              ...prev,
              title: draft.raw_title ?? (draft.title === 'Untitled draft' ? '' : draft.title),
              machine_ID: draft.machine_ID || '',
              problem_category_ID: draft.problem_category_ID || '',
              description: draft.description || '',
              priority_ID: draft.priority_ID || '',
            }));
            if (draft.attachments && Array.isArray(draft.attachments)) {
              setExistingDraftAttachments(draft.attachments);
            }
          }
        })
        .catch((err) => console.error('Failed to load draft:', err));
    }
  }, [location.state]);

  // Load escalated AI handoff prefill if redirected from AI Support triage or route state
  useEffect(() => {
    const prefill = location.state?.prefillData;
    if (prefill) {
      setFormData((prev) => {
        const nextTitle = prev.title || prefill.title || prefill.problemSummary || '';
        const nextDesc = prev.description || prefill.description || prefill.conversationSummary || '';
        const rawMachine = prefill.machine_ID || prefill.machineModel || prefill.machine_name || prefill.machine;
        const resolvedMachine = prev.machine_ID || resolveMachineId(rawMachine, options.machines);

        // The category follows the item (spec 0047), so only the item is carried over.
        return {
          ...prev,
          title: nextTitle,
          description: nextDesc,
          machine_ID: resolvedMachine || prev.machine_ID,
          origin: 'ai_chatbot',
          conversation_id: location.state?.conversationId || location.state?.conversation_id || location.state?.fromConversationId || prev.conversation_id,
        };
      });
    }

    const convId = location.state?.conversationId || location.state?.conversation_id || location.state?.fromConversationId;
    if (convId && !draftId) {
      getEscalateHandoff(convId)
        .then((res) => {
          const handoff = res?.data || res;
          if (handoff) {
            setFormData((prev) => {
              const nextTitle = prev.title || handoff.title || '';
              const nextDesc = prev.description || handoff.description || '';
              // Spec 0047 (AC-11): the chat hands over the owned item it identified (machine_ID).
              const rawMachine = handoff.machine_ID || handoff.machine;
              const resolvedMachine = prev.machine_ID || resolveMachineId(rawMachine, options.machines);

              return {
                ...prev,
                title: nextTitle,
                description: nextDesc,
                machine_ID: resolvedMachine || prev.machine_ID,
                origin: 'ai_chatbot',
                conversation_id: convId,
              };
            });
          }
        })
        .catch((err) => {
          console.warn('Could not prefill escalation handoff payload:', err);
        });
    }
  }, [location.state, options.machines, draftId, resolveMachineId]);

  // Spec 0047: the customer picks one of their own equipment or software items, and the item decides
  // the category (equipment is Service, software is Software). The server applies the same rule.
  const assets = options.assets || [];
  const selectedAsset = assets.find((a) => String(a.machine_ID) === String(formData.machine_ID)) || null;
  const derivedCategoryName = selectedAsset ? (selectedAsset.asset_type === 'software' ? 'Software' : 'Service') : '';
  const derivedCategoryId = derivedCategoryName
    ? ((options.problem_categories || []).find(
      (c) => String(c.category_name || '').trim().toLowerCase() === derivedCategoryName.toLowerCase()
    )?.problem_category_ID ?? '')
    : '';
  // Items with an expired contract stay pickable; the server sends the note to show.
  const withContractNote = (label, asset) => (asset?.contract_note ? `${label} (${asset.contract_note})` : label);
  const equipmentAssets = assets.filter((a) => a.asset_type !== 'software');
  const softwareAssets = assets.filter((a) => a.asset_type === 'software');

  // Keep the stored category in step with the item, so drafts and the summary show the same value.
  useEffect(() => {
    setFormData((prev) => (
      String(prev.problem_category_ID || '') === String(derivedCategoryId)
        ? prev
        : { ...prev, problem_category_ID: derivedCategoryId }
    ));
  }, [derivedCategoryId]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleCasingBlur = (field) => () => {
    setFormData((prev) => ({
      ...prev,
      [field]: normalizeCasing(prev[field]),
    }));
  };

  const handleDescriptionBlur = () => {
    const raw = formData.description || '';
    const normalized = normalizeCasing(raw);
    if (normalized !== raw) {
      setFormData((prev) => ({ ...prev, description: normalized }));
    }
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setDraftMessage('');
    setError('');

    const hasScanning = files.some((f) => f.status === 'scanning');
    if (hasScanning) {
      setError(scanningOn
        ? 'Please wait for file scanning to complete before saving draft.'
        : 'Please wait for file uploads to complete before saving draft.');
      setSavingDraft(false);
      return;
    }

    try {
      const cleanNewFiles = files.filter((f) => f.status === 'clean');
      const preparedNewAttachments = [];
      for (const f of cleanNewFiles) {
        if (f.attachmentId) {
          preparedNewAttachments.push({
            id: f.attachmentId,
            attachment_id: f.attachmentId,
            name: f.name,
            url: f.url || null,
            size: f.size || null,
          });
        } else if (f.file) {
          const uploaded = await uploadAttachments([f.file]);
          const upItem = Array.isArray(uploaded) ? uploaded[0] : (uploaded?.attachments?.[0] || uploaded?.data?.[0]);
          if (upItem?.id || upItem?.attachment_ID) {
            preparedNewAttachments.push({
              id: upItem.id || upItem.attachment_ID,
              attachment_id: upItem.id || upItem.attachment_ID,
              name: f.name,
              url: upItem.url || null,
              size: f.size || null,
            });
          }
        }
      }

      const allDraftAttachments = [
        ...existingDraftAttachments,
        ...preparedNewAttachments,
      ];

      const payload = {
        client_id: customerId,
        title: (formData.title || '').trim(),
        machine_ID: formData.machine_ID ? Number(formData.machine_ID) : null,
        problem_category_ID: formData.problem_category_ID ? Number(formData.problem_category_ID) : null,
        description: formData.description || '',
        attachments: allDraftAttachments,
      };
      if (formData.priority_ID) {
        payload.priority_ID = Number(formData.priority_ID);
      }
      if (draftId) {
        payload.id = draftId;
      }
      const res = await saveTicketDraft(payload);
      if (res?.draft?.id) {
        setDraftId(res.draft.id);
      }
      if (res?.draft?.attachments) {
        setExistingDraftAttachments(res.draft.attachments);
        setFiles([]);
      }
      setDraftMessage('Draft saved successfully! Redirecting to My Drafts...');
      navigate('/my-tickets?tab=drafts', { state: { tab: 'drafts', draftSavedAt: Date.now() } });
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to save draft. Please try again.');
    } finally {
      setSavingDraft(false);
    }
  };

  const scanUploadedFile = async (fileItem) => {
    try {
      const res = await uploadAttachments([fileItem.file]);
      const uploaded = Array.isArray(res) ? res[0] : (res?.attachments?.[0] || res?.data?.[0]);

      if (uploaded?.status === 'quarantined') {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === fileItem.id
              ? {
                  ...f,
                  status: 'quarantined',
                  attachmentId: uploaded.id || uploaded.attachment_ID,
                  threatName: uploaded.threat_name || 'Malware detected',
                }
              : f
          )
        );
      } else {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === fileItem.id
              ? {
                  ...f,
                  status: 'clean',
                  attachmentId: uploaded?.id || uploaded?.attachment_ID,
                  url: uploaded?.url,
                }
              : f
          )
        );
      }
    } catch (err) {
      console.warn('Security scan inspection error:', err);
      // Fallback: If upload endpoint returned a 422 with quarantine or security error
      if (err?.response?.status === 422 && /malware|threat|virus|quarantin/i.test(err?.response?.data?.message || '')) {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === fileItem.id
              ? {
                  ...f,
                  status: 'quarantined',
                  threatName: 'Threat signature identified',
                }
              : f
          )
        );
      } else {
        // The server rejected the file (size, type, count, or an outage). Never mark it clean:
        // a file without a stored attachment id would be silently dropped on submit.
        const serverMessage =
          err?.response?.data?.errors?.attachments?.[0] ||
          err?.response?.data?.message ||
          'This file could not be uploaded. Please remove it and try again.';
        setFileError(serverMessage);
        setFiles((prev) => prev.filter((f) => f.id !== fileItem.id));
      }
    }
  };

  const handleFileChange = (e) => {
    setFileError('');
    const selectedFiles = Array.from(e.target.files);
    if (selectedFiles.length > 0) {
      const { maxFileSizeMB, maxFileCount, allowedFileTypes } = fileLimits;
      const maxIndividual = maxFileSizeMB * 1024 * 1024;
      const maxTotal = maxIndividual * maxFileCount;
      const allowedExts = allowedFileTypes.map((t) => '.' + t.toLowerCase());

      if (files.length + selectedFiles.length > maxFileCount) {
        setFileError(`You can attach a maximum of ${maxFileCount} files.`);
        e.target.value = '';
        return;
      }

      let currentTotalSize = files.reduce((acc, f) => acc + f.size, 0);

      const newItems = [];
      for (const file of selectedFiles) {
        const ext = '.' + file.name.split('.').pop().toLowerCase();
        if (!allowedExts.includes(ext)) {
          setFileError(`Invalid file type "${file.name}". Supported formats: ${allowedFileTypes.join(', ')}.`);
          e.target.value = '';
          return;
        }

        if (file.size > maxIndividual) {
          setFileError(`File "${file.name}" exceeds the maximum limit of ${maxFileSizeMB}MB.`);
          e.target.value = '';
          return;
        }

        currentTotalSize += file.size;
        if (currentTotalSize > maxTotal) {
          setFileError(`Total attachments size exceeds the maximum limit of ${maxFileSizeMB * maxFileCount}MB.`);
          e.target.value = '';
          return;
        }

        newItems.push({
          id: Math.random().toString(36).substring(2, 9),
          file,
          name: file.name,
          size: file.size,
          status: 'scanning',
        });
      }

      setFiles((prev) => [...prev, ...newItems]);
      e.target.value = '';

      for (const item of newItems) {
        scanUploadedFile(item);
      }
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    if (systemStatus === 'Under Maintenance') {
      setError('Ticket submission is currently disabled. The system is undergoing scheduled maintenance.');
      return;
    }

    const limitConfig = getMaxOpenTicketsLimit();
    if (!limitConfig.isUnlimited) {
      let openCount = customerOpenCount;
      try {
        const freshCount = await fetchCustomerOpenCount();
        if (typeof freshCount === 'number') {
          openCount = freshCount;
        }
      } catch (err) {
        console.warn('Failed to refresh open ticket count before submit:', err);
      }

      if (openCount >= limitConfig.limit) {
        setError(`You've reached the maximum number of open tickets (${limitConfig.limit}). Resolve or close an existing ticket before submitting another.`);
        return;
      }
    }

    const titleTrim = (formData.title || '').trim();
    const descTrim = (formData.description || '').trim();
    if (!titleTrim || !descTrim) {
      setError('Please complete all required fields.');
      return;
    }
    if (!selectedAsset) {
      setError('Please choose the equipment or software that has the problem.');
      return;
    }
    if (titleTrim.length < 5) {
      setError('Title must be at least 5 characters.');
      return;
    }
    if (descTrim.length < 20) {
      setError('Description must be at least 20 characters.');
      return;
    }

    // The department follows the item's category on the server, so there is nothing more to confirm.
    const finalTitle = needsProperCasing(titleTrim) ? formatProperTitleCase(titleTrim) : titleTrim;
    setFormData((prev) => ({ ...prev, title: finalTitle }));

    const hasScanning = files.some((f) => f.status === 'scanning');
    if (hasScanning) {
      setError(scanningOn
        ? 'Security scan in progress. Please wait for attachment verification to complete before submitting.'
        : 'Upload in progress. Please wait for attachments to finish uploading before submitting.');
      return;
    }
    const hasQuarantined = files.some((f) => f.status === 'quarantined');
    if (hasQuarantined) {
      setError('One or more attachments were blocked and quarantined by the security scanner. Please remove quarantined files to proceed.');
      return;
    }

    setError('');
    setPendingAction({ type: 'submit', finalTitle });
  };

  const handleConfirmPendingAction = async () => {
    if (!pendingAction) return;
    if (pendingAction.type === 'submit') {
      const { finalTitle } = pendingAction;
      setPendingAction(null);
      await submitTicketWithTitle(finalTitle);
    } else if (pendingAction.type === 'draft') {
      setPendingAction(null);
      await handleSaveDraft();
    } else if (pendingAction.type === 'cancel') {
      setPendingAction(null);
      executeCancelNavigate();
    }
  };

  const submitTicketWithTitle = async (finalTitle) => {
    setError('');

    const hasScanning = files.some((f) => f.status === 'scanning');
    if (hasScanning) {
      setError(scanningOn
        ? 'Security scan in progress. Please wait for attachment verification to complete before submitting.'
        : 'Upload in progress. Please wait for attachments to finish uploading before submitting.');
      return;
    }

    const hasQuarantined = files.some((f) => f.status === 'quarantined');
    if (hasQuarantined) {
      setError('One or more attachments were blocked and quarantined by the security scanner. Please remove quarantined files to proceed.');
      return;
    }

    setSubmitting(true);

    try {
      const normalizedDesc = normalizeCasing(formData.description);
      setFormData((prev) => ({ ...prev, title: finalTitle, description: normalizedDesc }));
      const payload = new FormData();
      payload.append('title', finalTitle);
      // Category and department are set by the server from the item (spec 0047 AC-5).
      payload.append('machine_ID', formData.machine_ID);
      payload.append('description', normalizedDesc);
      if (formData.priority_ID) {
        payload.append('priority_ID', formData.priority_ID);
      }
      if (draftId) {
        payload.append('draft_id', draftId);
      }
      if (formData.origin) {
        payload.append('origin', formData.origin);
      }
      if (formData.conversation_id) {
        payload.append('conversation_id', formData.conversation_id);
      }
      if (existingDraftAttachments && existingDraftAttachments.length > 0) {
        existingDraftAttachments.forEach((att) => {
          const id = typeof att === 'number'
            ? att
            : (att.id || att.attachment_id || att.attachment_ID || (Number(att) || null));
          if (id) {
            payload.append('attachments[]', id);
          }
        });
      }
      if (files && files.length > 0) {
        const cleanFiles = files.filter((f) => f.status === 'clean');
        cleanFiles.forEach((f) => {
          if (f.attachmentId) {
            payload.append('attachments[]', f.attachmentId);
          } else if (f.file) {
            payload.append('attachments[]', f.file);
          }
        });
      }
      
      const response = await createTicket(payload);
      const newTicket = response.ticket || response.dashboard_ticket || response;
      const newTicketId = newTicket?.ticket_ID || response.ticket_ID || response.id;
      setCreatedTicketId(newTicketId);

      // Build optimistic attachment list from the files the customer uploaded so the Files tab
      // is populated immediately when the post-submit summary modal opens. useLiveTicket will
      // replace these with the authoritative server records once the background fetch completes.
      const submittedAttachments = (() => {
        // Prefer the attachment records the server returned (most reliable).
        const serverAtts =
          newTicket?.attachments ||
          newTicket?.ticket_attachments ||
          response?.attachments ||
          [];
        if (Array.isArray(serverAtts) && serverAtts.length > 0) return serverAtts;

        // Fall back to the local File objects we sent so the tab is never empty on first open.
        const cleanFiles = files.filter((f) => f.status === 'clean');
        const draftAtts = existingDraftAttachments.map((att, idx) => ({
          id: att.id || att.attachment_id || `draft-att-${idx}`,
          name: att.name || att.file_name || `Attachment #${idx + 1}`,
          url: att.url || att.path || '',
          source: 'ticket',
        }));
        const uploadedAtts = cleanFiles.map((f, idx) => ({
          id: f.attachmentId || `upload-att-${idx}`,
          name: f.name || f.file?.name || `File ${idx + 1}`,
          url: f.url || f.preview || '',
          source: 'ticket',
        }));
        return [...draftAtts, ...uploadedAtts];
      })();

      const createdTicketObj = {
        ...newTicket,
        id: newTicket.ticket_number || (newTicketId ? `TKT-${String(newTicketId).padStart(4, '0')}` : 'TKT-0001'),
        ticket_ID: newTicketId,
        title: finalTitle.trim(),
        description: normalizedDesc.trim(),
        priority: newTicket?.priority_name
          || (typeof newTicket?.priority === 'string' ? newTicket.priority : newTicket?.priority?.priority_name)
          || options.ticket_priorities?.find(p => String(p.priority_ID || p.id) === String(newTicket?.priority_ID ?? formData.priority_ID))?.priority_name
          || 'Low',
        category: derivedCategoryName || 'General',
        equipment: selectedAsset?.name || 'Equipment',
        status: 'Open',
        date_created: new Date().toISOString(),
        attachments: submittedAttachments,
      };
      setCreatedTicketSummary(createdTicketObj);
      setShowCreatedSummaryModal(true);
      fetchCustomerOpenCount();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to submit ticket. Please try again.');
      console.error(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSuccessClose = () => {
    setSuccessModal(false);
    if (createdTicketId) {
      navigate('/messages', { state: { selectedTicketId: createdTicketId } });
    } else {
      navigate('/customer-dashboard');
    }
  };

  const priorityOptions = options.priority_options?.length
    ? options.priority_options
    : (options.ticket_priorities || []).map((p) => ({
      value: p.priority_ID,
      label: p.priority_name,
    }));

  return (
    <>
      <div className="max-w-4xl mx-auto space-y-6 font-sans">
        <PageHeader
          title="Create New Ticket"
          subtitle="Submit a new support and diagnostic request for your equipment."
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCancelOrBack}
              className="cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4 mr-1.5" />
              Back
            </Button>
          }
        />

        {/* Spec 3.1: the machine list comes from the CMS; warn when it may be stale. */}
        <CmsSyncBanner />

        {isFromAi && (
          <div className="rounded-xl p-3.5 bg-blue-50/80 border border-blue-200 text-xs text-primary flex items-center justify-between shadow-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold uppercase tracking-wider text-[10px] bg-blue-100 text-[#252578] px-2 py-0.5 rounded-md">AI Support Prefill</span>
              <span className="font-medium text-slate-700">Problem details from your AI Support conversation have been prefilled. Review and complete your submission.</span>
            </div>
          </div>
        )}

        {draftMessage && (
          <div className="mb-6 rounded-xl p-4 text-sm font-medium border border-emerald-200 bg-emerald-50 text-emerald-800 flex items-start gap-3 transition-all animate-fadeIn">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="flex-1 flex justify-between items-center">
              <span>{draftMessage}</span>
              <button
                type="button"
                onClick={() => navigate('/my-tickets', { state: { tab: 'drafts' } })}
                className="text-xs font-bold text-emerald-900 underline hover:no-underline ml-3 cursor-pointer"
              >
                View My Drafts
              </button>
            </div>
          </div>
        )}

        {draftId && (
          <div className="mb-6 rounded-xl p-3.5 bg-blue-50/70 border border-blue-200 text-xs text-primary flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="font-bold uppercase tracking-wider text-[10px] bg-blue-100 px-2 py-0.5 rounded-md text-primary">Draft Mode</span>
              <span>You are editing draft #{draftId}. Your changes can be re-saved as draft or submitted.</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setDraftId(null);
                setFormData({ title: '', machine_ID: '', problem_category_ID: '', description: '', priority_ID: '' });
                setExistingDraftAttachments([]);
                setFiles([]);
              }}
              className="text-muted-slate hover:text-dark-slate text-xs font-semibold underline hover:no-underline cursor-pointer"
            >
              Clear and start fresh
            </button>
          </div>
        )}

        {error && (
          <PersistentBanner
            variant="error"
            message={error}
          />
        )}

        {systemStatus === 'Under Maintenance' && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900 flex items-start gap-3 shadow-xs">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold">System Under Maintenance</h3>
              <p className="text-xs text-amber-800 mt-1">
                The ticketing system is currently undergoing scheduled maintenance. Ticket creation is temporarily disabled. Please check back later.
              </p>
            </div>
          </div>
        )}

        <div className="bg-card border border-border rounded-xl p-6 sm:p-8 shadow-xs">
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-1.5">
                <Label htmlFor="ticket-title">Ticket Title <span className="text-destructive">*</span></Label>
                <Input
                  id="ticket-title"
                  name="title"
                  type="text"
                  required
                  value={formData.title}
                  onChange={handleChange}
                  placeholder="Brief description of the issue"
                />
              </div>

              {/* Spec 0047 (AC-3): one picker with only the customer's own equipment and software. */}
              <div className="space-y-1.5">
                <Label htmlFor="ticket-machine">
                  Equipment / Software <span className="text-destructive">*</span>
                </Label>
                {loadingOptions ? (
                  <Skeleton className="h-10 w-full rounded-lg" data-testid="equipment-skeleton" aria-label="Loading equipment and software" />
                ) : (
                <select
                  id="ticket-machine"
                  name="machine_ID"
                  required
                  value={formData.machine_ID}
                  onChange={handleChange}
                  disabled={loadingOptions}
                  className="flex h-10 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-dark-slate shadow-xs focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 outline-none disabled:opacity-50"
                >
                  <option value="">Select your equipment or software</option>
                  {equipmentAssets.length > 0 && (
                    <optgroup label="Equipment">
                      {equipmentAssets.map((a) => (
                        <option key={a.machine_ID} value={a.machine_ID}>{withContractNote(a.label || a.name, a)}</option>
                      ))}
                    </optgroup>
                  )}
                  {softwareAssets.length > 0 && (
                    <optgroup label="Software">
                      {softwareAssets.map((a) => (
                        <option key={a.machine_ID} value={a.machine_ID}>{withContractNote(a.name, a)}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
                )}
                {selectedAsset?.contract_note && (
                  <p className="text-xs font-medium text-red-700 mt-2" data-testid="asset-contract-note">
                    {selectedAsset.contract_note}. You can still report the problem.
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ticket-description">Detailed Description <span className="text-destructive">*</span></Label>
              <Textarea
                id="ticket-description"
                name="description"
                required
                rows={5}
                value={formData.description}
                onChange={handleChange}
                onBlur={handleDescriptionBlur}
                placeholder="Please describe symptoms, error messages, and current machine status in detail..."
              />
            </div>

            {/* Spec 0047 (AC-4): the category follows the chosen item; the customer only double checks it. */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-1.5">
                <Label htmlFor="ticket-category">Problem Category</Label>
                {loadingOptions ? (
                  <Skeleton className="h-10 w-full rounded-lg" data-testid="category-skeleton" aria-label="Loading problem category" />
                ) : (
                <div
                  id="ticket-category"
                  aria-readonly="true"
                  data-testid="derived-category"
                  className="flex h-10 w-full items-center rounded-lg border border-border bg-page px-3 text-sm text-dark-slate"
                >
                  {derivedCategoryName || <span className="text-muted-slate">Set automatically from your equipment or software</span>}
                </div>
                )}
                <p className="text-xs text-muted-slate">
                  Equipment problems go to Service, software problems go to Software.
                </p>
              </div>
            </div>


            <div className="space-y-2">
              <Label>Attachments (Optional)</Label>
              <div className="border-2 border-dashed border-border rounded-xl p-6 text-center hover:bg-slate-50 transition-colors">
                <input
                  type="file"
                  id="ticket-creation-file-upload"
                  className="hidden"
                  onChange={handleFileChange}
                  accept={fileLimits.allowedFileTypes.map((t) => `.${t.toLowerCase()}`).join(',')}
                  multiple
                />
                <label htmlFor="ticket-creation-file-upload" className="cursor-pointer flex flex-col items-center">
                  <div className="h-10 w-10 rounded-full bg-blue-50 text-accent flex items-center justify-center mb-2">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <span className="text-sm font-semibold text-primary">Click to upload files</span>
                  <span className="text-xs text-muted-slate mt-1 uppercase tracking-wider">
                    {fileLimits.allowedFileTypes.join(', ')} — max {fileLimits.maxFileSizeMB}MB per file, {fileLimits.maxFileCount} files
                  </span>
                </label>
              </div>

              {/* Saved Draft Attachments */}
              {existingDraftAttachments.length > 0 && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs font-semibold text-muted-slate uppercase tracking-wide">Saved Draft Attachments ({existingDraftAttachments.length})</p>
                  {existingDraftAttachments.map((att, idx) => {
                    const attName = att.name || att.file_name || (typeof att === 'string' ? att.split('/').pop() : `Attachment #${idx + 1}`);
                    return (
                      <div key={`existing-${idx}`} className="rounded-xl border border-blue-200 bg-blue-50/40 p-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-sm text-primary">
                          <span className="font-medium truncate max-w-xs">{attName}</span>
                          <span className="text-[10px] text-accent font-semibold px-2 py-0.5 rounded-full bg-blue-100">Draft File</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setExistingDraftAttachments((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-muted-slate hover:text-destructive hover:bg-red-50 rounded-full transition-colors cursor-pointer"
                          title="Remove draft attachment"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Uploaded Files with Malware Inspection States */}
              {files.length > 0 && (
                <div className="mt-3 space-y-2.5">
                  {files.map((item, idx) => {
                    const isScanning = item.status === 'scanning';
                    const isQuarantined = item.status === 'quarantined';
                    const isClean = item.status === 'clean';

                    return (
                      <div
                        key={item.id || idx}
                        className={`rounded-xl border p-3.5 transition-all ${
                          isQuarantined
                            ? 'border-destructive/40 bg-destructive/5 shadow-xs'
                            : isScanning
                              ? 'border-amber-200 bg-amber-50/40 shadow-xs'
                              : 'border-emerald-200 bg-emerald-50/30'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {isScanning ? (
                              <RefreshCw size={18} className="animate-spin text-amber-600 shrink-0" />
                            ) : isQuarantined ? (
                              <ShieldAlert size={18} className="text-destructive shrink-0" />
                            ) : (
                              <ShieldCheck size={18} className="text-emerald-600 shrink-0" />
                            )}

                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`text-sm font-semibold truncate max-w-xs ${
                                    isQuarantined ? 'text-destructive line-through' : 'text-dark-slate'
                                  }`}
                                >
                                  {item.name}
                                </span>
                                <span className="text-xs text-muted-slate">
                                  ({(item.size / (1024 * 1024)).toFixed(2)} MB)
                                </span>

                                {isScanning && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                                    {scanningOn ? 'Scanning…' : 'Uploading…'}
                                  </span>
                                )}
                                {isClean && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                                    {scanningOn ? 'Clean & Verified' : 'Uploaded'}
                                  </span>
                                )}
                                {isQuarantined && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-destructive/15 text-destructive border border-destructive/30">
                                    Blocked
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                              isQuarantined
                                ? 'text-destructive hover:text-white hover:bg-destructive bg-destructive/10'
                                : 'text-muted-slate hover:text-destructive hover:bg-red-50'
                            }`}
                            title="Remove attachment"
                            aria-label="Remove attachment"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>

                        {isQuarantined && (
                          <div className="mt-2.5 pt-2 border-t border-destructive/20 text-xs text-destructive flex items-start justify-between gap-3">
                            <p className="leading-relaxed">
                              <strong>Security Alert:</strong> This file was flagged by security scanning and quarantined for your protection. Please remove it and select a clean file.
                            </p>
                            <button
                              type="button"
                              onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                              className="shrink-0 text-xs font-bold text-destructive hover:underline cursor-pointer"
                            >
                              Remove file
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {fileError && <p className="text-xs text-destructive mt-1 font-medium">{fileError}</p>}
            </div>

            <div className="flex flex-wrap justify-end gap-3 pt-4 border-t border-border">
              <Button
                type="button"
                variant="outline"
                onClick={handleCancelOrBack}
                className="cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPendingAction({ type: 'draft' })}
                disabled={loadingOptions || savingDraft || submitting || systemStatus === 'Under Maintenance'}
                className="cursor-pointer"
              >
                {savingDraft ? 'Saving Draft...' : 'Save as Draft'}
              </Button>
              <Button
                type="submit"
                variant="default"
                disabled={loadingOptions || submitting || savingDraft || systemStatus === 'Under Maintenance'}
                className="cursor-pointer"
              >
                {submitting ? 'Submitting...' : systemStatus === 'Under Maintenance' ? 'Maintenance Active' : 'Submit Ticket'}
              </Button>
            </div>
          </form>
        </div>
      </div>

      <NotificationModal
        isOpen={successModal}
        type="success"
        title="Ticket Submitted Successfully!"
        message="Your support ticket has been created and will be reviewed shortly."
        onClose={handleSuccessClose}
      />

      {showCreatedSummaryModal && createdTicketSummary && (
        <CustomerTicketDetailModal
          ticket={createdTicketSummary}
          onClose={() => {
            setShowCreatedSummaryModal(false);
            navigate('/customer-dashboard');
          }}
          onDiscard={null}
          onReopen={null}
          onResolve={null}
          allowReopen={false}
          onDone={() => {
            setShowCreatedSummaryModal(false);
            navigate('/my-tickets');
          }}
          customerName={user?.name || `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || 'Customer'}
        />
      )}

      {showAiBackConfirm && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-2xl border border-gray-200 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-gray-900">Return to AI Chatbot?</h3>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Are you sure you want to go back to the AI chatbot? You can save your ticket as a draft before leaving, or return without saving.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAiBackConfirm(false)}
                className="w-full sm:w-auto px-3.5 py-2 text-xs font-semibold text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBackWithoutSaving}
                className="w-full sm:w-auto px-3.5 py-2 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 border border-gray-300 rounded-lg transition-colors cursor-pointer"
              >
                Go Back without Saving
              </button>
              <button
                type="button"
                onClick={async () => {
                  setShowAiBackConfirm(false);
                  await handleSaveDraft();
                }}
                disabled={savingDraft}
                className="w-full sm:w-auto px-4 py-2 text-xs font-semibold text-white bg-[#252578] hover:bg-[#1d1d60] rounded-lg transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 shadow-xs"
              >
                {savingDraft ? <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" /> : null}
                <span>Save to Draft</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {(() => {
        const confirmConfigs = {
          submit: {
            title: 'Submit Ticket?',
            description: 'Are you sure you want to submit this support ticket?',
            confirmLabel: 'Submit Ticket',
            cancelLabel: 'Cancel',
            variant: 'primary',
            icon: <Send className="h-6 w-6" />,
          },
          draft: {
            title: 'Save Ticket as Draft?',
            description: 'Your current ticket details will be saved as a draft so you can continue later.',
            confirmLabel: 'Save Draft',
            cancelLabel: 'Cancel',
            variant: 'primary',
            icon: <FileText className="h-6 w-6" />,
          },
          cancel: {
            title: 'Cancel Ticket Creation?',
            description: 'Are you sure you want to cancel? Any unsaved changes will be lost.',
            confirmLabel: 'Discard & Leave',
            cancelLabel: 'Keep Editing',
            variant: 'warning',
            icon: null,
          },
        };
        const cfg = pendingAction ? confirmConfigs[pendingAction.type] : null;
        return (
          <ConfirmationModal
            isOpen={!!cfg}
            onClose={() => !(submitting || savingDraft) && setPendingAction(null)}
            onConfirm={handleConfirmPendingAction}
            title={cfg?.title || ''}
            description={cfg?.description || ''}
            confirmLabel={cfg?.confirmLabel || 'Confirm'}
            cancelLabel={cfg?.cancelLabel || 'Cancel'}
            variant={cfg?.variant || 'primary'}
            loading={submitting || savingDraft}
            icon={cfg?.icon ?? null}
          />
        );
      })()}
    </>
  );
}
