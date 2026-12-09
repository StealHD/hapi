package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.CursorModelCatalog
import app.hapi.protocol.catalog.CursorModelGroup
import app.hapi.protocol.catalog.ModelCatalog
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModeTone
import app.hapi.protocol.catalog.PermissionModes

/**
 * Session config sheet (B-M3b + slice C): permission mode / model / effort /
 * fast mode (codex service tier) / two-level cursor model & variant sections,
 * catalog-driven per flavor. Pickers apply optimistically through the
 * ViewModel ([ChatViewModel.setPermissionMode] & co.); a flavor without a
 * known catalog simply hides that section (web parity).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionConfigSheet(
    config: SessionConfigUi,
    contextUsage: ContextUsageIndicator?,
    onDismiss: () -> Unit,
    onSetPermissionMode: (PermissionMode) -> Unit,
    onSetModel: (String?) -> Unit,
    onSetEffort: (String?) -> Unit,
    onLoadModelOptions: () -> Unit,
    onSetServiceTier: (String) -> Unit = {},
    onRetryModels: () -> Unit = onLoadModelOptions,
    onSetCollaborationMode: (String) -> Unit = {},
    onReconnectDesktop: () -> Unit = {},
) {
    // Re-run on flavor change: a reopened session of another flavor must fetch
    // its own catalogs. Also on model change — the opencode effort options are
    // model-scoped, so a switch (from this sheet or another client's patch)
    // must refresh them. [ChatViewModel.loadModelOptions] dedupes per flavor
    // and, for opencode, per model.
    LaunchedEffect(config.flavor, config.model, config.active) {
        if (config.active) onLoadModelOptions()
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        SessionConfigSheetContent(
            config = config,
            contextUsage = contextUsage,
            onSetPermissionMode = onSetPermissionMode,
            onSetModel = onSetModel,
            onSetEffort = onSetEffort,
            onSetServiceTier = onSetServiceTier,
            onSetCollaborationMode = onSetCollaborationMode,
            onReconnectDesktop = onReconnectDesktop,
            onLoadModelOptions = onRetryModels,
        )
    }
}

@Composable
internal fun SessionConfigSheetContent(
    config: SessionConfigUi,
    onSetPermissionMode: (PermissionMode) -> Unit,
    onSetModel: (String?) -> Unit,
    onSetEffort: (String?) -> Unit,
    onSetServiceTier: (String) -> Unit = {},
    contextUsage: ContextUsageIndicator? = null,
    onSetCollaborationMode: (String) -> Unit = {},
    onReconnectDesktop: () -> Unit = {},
    onLoadModelOptions: () -> Unit = {},
) {
    val remoteSettingsEnabled = config.canChangeLiveSettings && !config.controlledByUser
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp)
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (!config.active && config.desktop != null) {
            Notice(stringResource(R.string.chat_config_desktop_offline))
            if (config.canWatchDesktop) {
                TextButton(onClick = onReconnectDesktop, enabled = !config.isApplying) {
                    Text(stringResource(R.string.sessions_action_reopen))
                }
            }
        } else if (!config.active) {
            Notice(stringResource(R.string.chat_config_offline_note))
        } else if (config.macOwnsControls) {
            Notice(stringResource(R.string.chat_config_desktop_mac_control))
        } else if (config.controlledByUser) {
            Notice(stringResource(R.string.chat_config_terminal_note))
        }
        if (config.isApplying) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(stringResource(R.string.chat_config_applying))
            }
        }
        config.configError?.let {
            Notice(if (it.isBlank()) stringResource(R.string.chat_notice_config_failed) else it)
        }

        // Context remaining lives here rather than in a strip above the
        // composer, which cost a transcript line on every screen.
        if (contextUsage != null) {
            SectionTitle(stringResource(R.string.chat_config_context))
            ContextUsageChip(indicator = contextUsage, modifier = Modifier.padding(vertical = 6.dp))
        }

        // Non-desktop agents may save a launch permission while inactive.
        // Desktop permissions require confirmation from the active Runner.
        val permissionSwitchWithheld = config.flavor == "copilot" && config.controlledByUser
        if (config.permissionModes.isNotEmpty() && !permissionSwitchWithheld) {
            SectionTitle(stringResource(R.string.chat_config_permission_mode))
            config.permissionModes.forEach { mode ->
                OptionRow(
                    label = mode.label,
                    selected = mode.wireId == (config.permissionMode ?: "default"),
                    tone = mode.tone,
                    enabled = config.canChangePermission &&
                        !(config.controlledByUser && config.flavor == "opencode" && mode.wireId == "plan"),
                    onClick = { onSetPermissionMode(mode) },
                )
            }
        }

        val modelOptions = config.modelOptions
        if (modelOptions != null || config.modelOptionsLoading) {
            SectionTitle(stringResource(R.string.chat_config_model))
            if (config.modelOptionsLoading) {
                Row(
                    modifier = Modifier.padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    Text(
                        text = stringResource(R.string.chat_config_loading_models),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.padding(start = 8.dp),
                    )
                }
            } else if (config.cursorModelGroups != null) {
                CursorModelRows(config.cursorModelGroups, config.model, remoteSettingsEnabled, onSetModel)
            } else if (modelOptions.isNullOrEmpty()) {
                Text(
                    text = stringResource(R.string.chat_config_models_unavailable),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.hapi.hint,
                )
                if (config.active && config.flavor == "codex") {
                    TextButton(onClick = onLoadModelOptions, enabled = !config.isApplying) {
                        Text(stringResource(R.string.chat_config_retry_models))
                    }
                }
            } else {
                val currentModel = normalizedCurrentModel(config)
                modelOptions.forEach { option ->
                    OptionRow(
                        label = option.label,
                        selected = option.value == currentModel,
                        enabled = remoteSettingsEnabled,
                        onClick = { onSetModel(option.value) },
                    )
                }
            }
        }

        val effortOptions = config.effortOptions
        if (effortOptions != null) {
            val reasoningFlavor = config.flavor == "codex" || config.flavor == "opencode"
            SectionTitle(
                stringResource(
                    if (reasoningFlavor) R.string.chat_config_reasoning_effort else R.string.chat_config_effort,
                ),
            )
            val currentEffort = normalizedCurrentEffort(config)
            // Pi only: tapping the selected level toggles it off (posts null);
            // other flavors re-post the same value (web parity).
            val piToggleOff = config.flavor == "pi"
            effortOptions.forEach { option ->
                OptionRow(
                    label = option.label,
                    selected = option.value == currentEffort,
                    enabled = config.canChangeLiveSettings && (!config.controlledByUser || config.flavor == "pi"),
                    onClick = {
                        if (piToggleOff && option.value != null && option.value == currentEffort) {
                            onSetEffort(null)
                        } else {
                            onSetEffort(option.value)
                        }
                    },
                )
            }
        }

        if (config.flavor == "codex") {
            SectionTitle(stringResource(R.string.chat_config_collaboration))
            OptionRow(
                label = stringResource(R.string.chat_config_collaboration_default),
                selected = config.collaborationMode != "plan",
                enabled = remoteSettingsEnabled,
                onClick = { onSetCollaborationMode("default") },
            )
            OptionRow(
                label = stringResource(R.string.chat_config_collaboration_plan),
                selected = config.collaborationMode == "plan",
                enabled = remoteSettingsEnabled,
                onClick = { onSetCollaborationMode("plan") },
            )
        }

        if (config.fastModeAvailable) {
            SectionTitle(stringResource(R.string.chat_config_fast_mode))
            val displayedTier = SessionConfigSections.displayedServiceTier(config.serviceTier)
            OptionRow(
                label = stringResource(R.string.chat_config_fast_mode_standard),
                selected = displayedTier == "standard",
                enabled = remoteSettingsEnabled,
                onClick = { onSetServiceTier("standard") },
            )
            OptionRow(
                label = stringResource(R.string.chat_config_fast_mode_fast),
                selected = displayedTier == "fast",
                enabled = remoteSettingsEnabled,
                onClick = { onSetServiceTier("fast") },
            )
        }
    }
}

/** Claude models normalize `auto`/`default` to the null Default row. */
private fun normalizedCurrentModel(config: SessionConfigUi): String? =
    if (config.flavor == "claude") ModelCatalog.normalizeClaudeModel(config.model) else config.model

private fun normalizedCurrentEffort(config: SessionConfigUi): String? = when (config.flavor) {
    "claude" -> ModelCatalog.normalizeClaudeEffort(config.effort)
    "codex", "opencode" -> SessionConfigSections.normalizeCodexReasoningEffort(config.effort)
    else -> config.effort
}

/**
 * Cursor dual picker (web parity): opening a multi-variant base only shows
 * its variants — nothing is sent until a variant (a complete id) is picked.
 */
@Composable
private fun CursorModelRows(
    groups: List<CursorModelGroup>,
    model: String?,
    enabled: Boolean,
    onSetModel: (String?) -> Unit,
) {
    var openedBase by remember(model, groups) { mutableStateOf(groups.firstOrNull { it.holds(model) }?.base) }
    OptionRow(label = "Auto", selected = CursorModelCatalog.isAuto(model), enabled = enabled, onClick = { onSetModel("auto") })
    groups.forEach { group ->
        val single = group.variants.singleOrNull()
        OptionRow(
            label = group.base,
            selected = group.holds(model),
            enabled = enabled,
            onClick = { if (single != null) onSetModel(single.value) else openedBase = group.base },
        )
        if (single == null && group.base == openedBase) {
            val selectedVariant = SessionConfigSections.cursorVariantSelected(model, group.variants)
            group.variants.forEach { variant ->
                OptionRow(
                    label = variant.label,
                    selected = variant.value != null && variant.value == selectedVariant,
                    enabled = enabled,
                    onClick = { onSetModel(variant.value) },
                    indent = 24.dp,
                )
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(top = 10.dp, bottom = 2.dp),
    )
}

@Composable
private fun OptionRow(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    tone: PermissionModeTone? = null,
    indent: Dp = 0.dp,
    enabled: Boolean = true,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, onClick = onClick)
            .padding(start = indent)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = when (tone) {
                PermissionModeTone.Danger -> MaterialTheme.colorScheme.error
                PermissionModeTone.Warning -> MaterialTheme.colorScheme.tertiary
                else -> MaterialTheme.colorScheme.onSurface
            },
            modifier = Modifier.padding(start = 8.dp),
        )
    }
}

@Composable
private fun Notice(text: String) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.hapi.hint,
            modifier = Modifier.padding(8.dp),
        )
    }
}

// -------------------------------------------------------------- previews --

@Preview(showBackground = true)
@Composable
private fun SessionConfigSheetPreview() {
    HapiTheme {
        Surface {
            SessionConfigSheetContent(
                config = SessionConfigUi(
                    flavor = "claude",
                    active = true,
                    controlledByUser = false,
                    permissionMode = "acceptEdits",
                    permissionModes = PermissionModes.forFlavor("claude"),
                    model = "opus",
                    modelOptions = ModelCatalog.claudeModelOptions("opus"),
                    modelOptionsLoading = false,
                    effort = "high",
                    effortOptions = ModelCatalog.claudeEffortOptions("high"),
                ),
                onSetPermissionMode = {},
                onSetModel = {},
                onSetEffort = {},
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun SessionConfigSheetCodexFastPreview() {
    HapiTheme {
        Surface {
            SessionConfigSheetContent(
                config = SessionConfigUi(
                    flavor = "codex",
                    active = true,
                    controlledByUser = false,
                    permissionMode = "default",
                    permissionModes = PermissionModes.forFlavor("codex"),
                    model = "gpt-5.3-codex",
                    modelOptions = emptyList(),
                    modelOptionsLoading = false,
                    effort = "high",
                    effortOptions = SessionConfigSections.codexReasoningEffortOptions("high", listOf("low", "medium", "high")),
                    serviceTier = "priority",
                    fastModeAvailable = true,
                ),
                onSetPermissionMode = {},
                onSetModel = {},
                onSetEffort = {},
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun SessionConfigSheetCodexLoadingPreview() {
    HapiTheme {
        Surface {
            SessionConfigSheetContent(
                config = SessionConfigUi(
                    flavor = "codex",
                    active = true,
                    controlledByUser = false,
                    permissionMode = "read-only",
                    permissionModes = PermissionModes.forFlavor("codex"),
                    model = null,
                    modelOptions = emptyList<CatalogOption>(),
                    modelOptionsLoading = true,
                    effort = null,
                    effortOptions = null,
                ),
                onSetPermissionMode = {},
                onSetModel = {},
                onSetEffort = {},
            )
        }
    }
}
