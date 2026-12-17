package com.example.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.model.CountryCode
import com.example.ui.theme.DeepSpaceSurface
import com.example.ui.theme.GlassBorder
import com.example.ui.theme.GlassBorderActive
import com.example.ui.theme.GlassCardFill
import com.example.ui.theme.GlassCardHighlight
import com.example.ui.theme.NeonCrimson
import com.example.ui.theme.NeonCyan
import com.example.ui.theme.NeonEmerald
import com.example.ui.theme.NeonViolet
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary

@Composable
fun GlassCard(
  modifier: Modifier = Modifier,
  highlighted: Boolean = false,
  paddingDp: Int = 6,
  content: @Composable ColumnScope.() -> Unit,
) {
  val shape = RoundedCornerShape(14.dp)
  val borderBrush =
    if (highlighted) {
      Brush.linearGradient(listOf(NeonCyan.copy(alpha = 0.7f), NeonViolet.copy(alpha = 0.6f)))
    } else {
      Brush.linearGradient(listOf(GlassBorder, GlassCardHighlight, GlassBorder))
    }

  Column(
    modifier =
      modifier
        .clip(shape)
        .background(
          Brush.verticalGradient(
            listOf(
              GlassCardFill.copy(alpha = 0.88f),
              DeepSpaceSurface.copy(alpha = 0.84f),
            ),
          ),
        )
        .border(width = 1.dp, brush = borderBrush, shape = shape)
        .padding(paddingDp.dp),
    content = content,
  )
}

@Composable
fun UnifiedHeaderAndVaultBar(
  isRunning: Boolean,
  savedCount: Int,
  completedCount: Int,
  logCount: Int,
  onDownloadXlsx: () -> Unit,
  onDeleteVault: () -> Unit,
  onOpenLogs: () -> Unit,
  modifier: Modifier = Modifier,
) {
  GlassCard(modifier = modifier.fillMaxWidth(), paddingDp = 5) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(5.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Column(modifier = Modifier.weight(1f).padding(start = 4.dp)) {
        Text(
          text = "MetaTask Matrix",
          style = MaterialTheme.typography.titleSmall,
          color = TextPrimary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text =
            if (isRunning) {
              "Running • Vault $savedCount ($completedCount ok)"
            } else {
              "Vault $savedCount • Done $completedCount"
            },
          style = MaterialTheme.typography.labelSmall,
          color = if (isRunning) NeonEmerald else TextSecondary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }

      Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (savedCount > 0) NeonEmerald else NeonEmerald.copy(alpha = 0.22f),
        modifier =
          Modifier
            .minimumInteractiveComponentSize()
            .testTag("download_xlsx_button")
            .clickable(enabled = savedCount > 0, onClick = onDownloadXlsx),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Download,
            contentDescription = "Download XLSX",
            tint = if (savedCount > 0) Color(0xFF031A10) else TextMuted,
            modifier = Modifier.size(15.dp),
          )
          Text(
            text = "XLSX",
            style = MaterialTheme.typography.labelSmall,
            color = if (savedCount > 0) Color(0xFF031A10) else TextMuted,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
          )
        }
      }

      IconButton(
        onClick = onDeleteVault,
        enabled = savedCount > 0 && !isRunning,
        modifier = Modifier.testTag("delete_vault_button"),
      ) {
        Icon(
          imageVector = Icons.Filled.DeleteOutline,
          contentDescription = "Delete Vault",
          tint = if (savedCount > 0 && !isRunning) NeonCrimson else TextMuted,
          modifier = Modifier.size(20.dp),
        )
      }

      Surface(
        shape = RoundedCornerShape(10.dp),
        color = Color.White.copy(alpha = 0.06f),
        border = BorderStroke(1.dp, GlassBorder),
        modifier =
          Modifier
            .minimumInteractiveComponentSize()
            .testTag("open_logs_button")
            .clickable(onClick = onOpenLogs),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Terminal,
            contentDescription = "Open live logs",
            tint = NeonCyan,
            modifier = Modifier.size(14.dp),
          )
          Text(
            text = "$logCount",
            style = MaterialTheme.typography.labelSmall,
            color = NeonCyan,
          )
        }
      }
    }
  }
}

@Composable
fun CountryChipSelector(
  selected: CountryCode,
  enabled: Boolean,
  onSelect: (CountryCode) -> Unit,
  modifier: Modifier = Modifier,
) {
  Row(
    modifier = modifier,
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    CountryCode.entries.forEach { country ->
      val isSelected = country == selected
      Surface(
        shape = RoundedCornerShape(9.dp),
        color = if (isSelected) NeonCyan.copy(alpha = 0.18f) else Color.White.copy(alpha = 0.05f),
        border =
          BorderStroke(
            width = 1.dp,
            color = if (isSelected) GlassBorderActive else GlassBorder,
          ),
        modifier =
          Modifier
            .weight(1f)
            .minimumInteractiveComponentSize()
            .testTag("country_chip_${country.code}")
            .clickable(enabled = enabled) { onSelect(country) },
      ) {
        Box(
          modifier = Modifier.padding(horizontal = 2.dp, vertical = 8.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = "${country.code}${country.dialCode}",
            style = MaterialTheme.typography.labelSmall,
            color = if (isSelected) NeonCyan else TextPrimary,
            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
          )
        }
      }
    }
  }
}

@Composable
fun NeonGradientActionButton(
  isRunning: Boolean,
  onStart: () -> Unit,
  onStop: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val gradient =
    if (isRunning) {
      Brush.horizontalGradient(listOf(NeonCrimson, Color(0xFFF97316)))
    } else {
      Brush.horizontalGradient(listOf(NeonCyan, NeonViolet))
    }

  Box(
    modifier =
      modifier
        .height(48.dp)
        .clip(RoundedCornerShape(10.dp))
        .background(gradient)
        .testTag(if (isRunning) "stop_all_button" else "start_all_button")
        .clickable { if (isRunning) onStop() else onStart() },
    contentAlignment = Alignment.Center,
  ) {
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(4.dp),
      modifier = Modifier.padding(horizontal = 10.dp),
    ) {
      Icon(
        imageVector = if (isRunning) Icons.Filled.Stop else Icons.Filled.PlayArrow,
        contentDescription = if (isRunning) "Stop automation" else "Start automation",
        tint = if (isRunning) Color.White else Color(0xFF041318),
        modifier = Modifier.size(18.dp),
      )
      Text(
        text = if (isRunning) "Stop" else "Start",
        style = MaterialTheme.typography.titleSmall,
        color = if (isRunning) Color.White else Color(0xFF041318),
        fontWeight = FontWeight.Bold,
        maxLines = 1,
      )
    }
  }
}

@Composable
fun TopControlPanel(
  password: String,
  country: CountryCode,
  bulkEmailsRaw: String,
  loadedEmailCount: Int,
  isRunning: Boolean,
  onPasswordChange: (String) -> Unit,
  onCountryChange: (CountryCode) -> Unit,
  onBulkEmailsChange: (String) -> Unit,
  onStart: () -> Unit,
  onStop: () -> Unit,
  modifier: Modifier = Modifier,
) {
  var passwordVisible by remember { mutableStateOf(false) }

  GlassCard(modifier = modifier.fillMaxWidth(), highlighted = isRunning, paddingDp = 6) {
    // Row 1: Country Chips + Start/Stop Neon Button
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      CountryChipSelector(
        selected = country,
        enabled = !isRunning,
        onSelect = onCountryChange,
        modifier = Modifier.weight(1f),
      )

      NeonGradientActionButton(
        isRunning = isRunning,
        onStart = onStart,
        onStop = onStop,
      )
    }

    Spacer(modifier = Modifier.height(6.dp))

    // Row 2: Account Password + Bulk Emails side by side (zero extra vertical height)
    Row(
      modifier = Modifier.fillMaxWidth().height(48.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      // Password field with eye toggle
      Box(
        modifier =
          Modifier
            .weight(0.46f)
            .fillMaxHeight()
            .clip(RoundedCornerShape(10.dp))
            .background(Color.Black.copy(alpha = 0.28f))
            .border(1.dp, GlassBorder, RoundedCornerShape(10.dp))
            .padding(start = 8.dp),
        contentAlignment = Alignment.CenterStart,
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(
            imageVector = Icons.Filled.Key,
            contentDescription = null,
            tint = NeonCyan,
            modifier = Modifier.size(14.dp),
          )
          Spacer(modifier = Modifier.width(4.dp))
          Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (password.isEmpty()) {
              Text(
                text = "Password",
                style = MaterialTheme.typography.labelSmall,
                color = TextMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            BasicTextField(
              value = password,
              onValueChange = onPasswordChange,
              enabled = !isRunning,
              singleLine = true,
              textStyle = MaterialTheme.typography.bodySmall.copy(color = TextPrimary),
              cursorBrush = SolidColor(NeonCyan),
              visualTransformation =
                if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
              modifier =
                Modifier
                  .fillMaxWidth()
                  .testTag("account_password_input"),
            )
          }
          IconButton(
            onClick = { passwordVisible = !passwordVisible },
            modifier = Modifier.testTag("password_visibility_toggle"),
          ) {
            Icon(
              imageVector = if (passwordVisible) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
              contentDescription = if (passwordVisible) "Hide password" else "Show password",
              tint = TextSecondary,
              modifier = Modifier.size(16.dp),
            )
          }
        }
      }

      // Bulk Emails paste box (scrollable internally, fixed 48dp height)
      Box(
        modifier =
          Modifier
            .weight(0.54f)
            .fillMaxHeight()
            .clip(RoundedCornerShape(10.dp))
            .background(Color.Black.copy(alpha = 0.28f))
            .border(1.dp, GlassBorder, RoundedCornerShape(10.dp))
            .padding(horizontal = 8.dp, vertical = 5.dp),
      ) {
        Box(modifier = Modifier.fillMaxSize()) {
          if (bulkEmailsRaw.isEmpty()) {
            Text(
              text = "Paste bulk emails...",
              style = MaterialTheme.typography.labelSmall,
              color = TextMuted,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          BasicTextField(
            value = bulkEmailsRaw,
            onValueChange = onBulkEmailsChange,
            enabled = !isRunning,
            textStyle = MaterialTheme.typography.labelSmall.copy(color = TextPrimary),
            cursorBrush = SolidColor(NeonCyan),
            modifier =
              Modifier
                .fillMaxSize()
                .padding(end = 36.dp)
                .testTag("bulk_emails_input"),
          )
          Surface(
            shape = RoundedCornerShape(6.dp),
            color = if (loadedEmailCount > 0) NeonEmerald.copy(alpha = 0.16f) else Color.White.copy(alpha = 0.06f),
            modifier = Modifier.align(Alignment.TopEnd),
          ) {
            Text(
              text = "$loadedEmailCount",
              style = MaterialTheme.typography.labelSmall,
              color = if (loadedEmailCount > 0) NeonEmerald else TextMuted,
              modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
fun DeleteVaultConfirmDialog(
  onConfirm: () -> Unit,
  onDismiss: () -> Unit,
) {
  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = DeepSpaceSurface,
    titleContentColor = TextPrimary,
    textContentColor = TextSecondary,
    title = {
      Text(
        text = "Delete All Saved Records",
        style = MaterialTheme.typography.titleMedium,
      )
    },
    text = {
      Text(
        text = "This will permanently clear all saved account credentials, 2FA secrets, and task counts from the local vault.",
        style = MaterialTheme.typography.bodyMedium,
      )
    },
    confirmButton = {
      Button(
        onClick = onConfirm,
        colors = ButtonDefaults.buttonColors(containerColor = NeonCrimson, contentColor = Color.White),
        modifier = Modifier.testTag("confirm_delete_vault_button"),
      ) {
        Text("Delete All")
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) {
        Text("Cancel", color = TextSecondary)
      }
    },
  )
}
