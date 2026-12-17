package com.example.ui

import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.CloseFullscreen
import androidx.compose.material.icons.filled.OpenInFull
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.example.model.TabState
import com.example.model.TabStatus
import com.example.ui.theme.DeepSpaceBg
import com.example.ui.theme.DeepSpaceSurface
import com.example.ui.theme.GlassBorder
import com.example.ui.theme.GlassBorderActive
import com.example.ui.theme.GlassCardFill
import com.example.ui.theme.NeonAmber
import com.example.ui.theme.NeonCrimson
import com.example.ui.theme.NeonCyan
import com.example.ui.theme.NeonEmerald
import com.example.ui.theme.NeonViolet
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.webview.WebViewAutomationBridge

@Composable
fun WebViewQuadGrid(
  tabStates: List<TabState>,
  bridgeProvider: (Int) -> WebViewAutomationBridge,
  onRunTab: (Int) -> Unit,
  onWipeTab: (Int) -> Unit,
  onZoomTab: (Int) -> Unit,
  modifier: Modifier = Modifier,
) {
  val zoomedIndex = tabStates.indexOfFirst { it.isZoomed }

  Column(
    modifier = modifier.fillMaxSize(),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    for (rowIdx in 0..1) {
      Row(
        modifier =
          Modifier
            .weight(1f)
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        for (colIdx in 0..1) {
          val tabIdx = rowIdx * 2 + colIdx
          val state = tabStates[tabIdx]
          WebViewTabCard(
            state = state,
            bridge = bridgeProvider(tabIdx),
            attachWebView = zoomedIndex != tabIdx,
            onRun = { onRunTab(tabIdx) },
            onWipe = { onWipeTab(tabIdx) },
            onZoom = { onZoomTab(tabIdx) },
            modifier =
              Modifier
                .weight(1f)
                .fillMaxHeight(),
          )
        }
      }
    }
  }
}

@Composable
fun WebViewTabCard(
  state: TabState,
  bridge: WebViewAutomationBridge,
  attachWebView: Boolean,
  onRun: () -> Unit,
  onWipe: () -> Unit,
  onZoom: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val statusColor =
    when (state.status) {
      TabStatus.PENDING -> TextSecondary
      TabStatus.RUNNING -> NeonCyan
      TabStatus.SUCCESS -> NeonEmerald
      TabStatus.FAILED -> NeonCrimson
      TabStatus.SKIPPED -> NeonAmber
    }

  val shape = RoundedCornerShape(14.dp)
  val borderColor =
    if (state.status == TabStatus.RUNNING) GlassBorderActive else GlassBorder

  Column(
    modifier =
      modifier
        .clip(shape)
        .background(
          Brush.verticalGradient(
            listOf(GlassCardFill.copy(alpha = 0.88f), DeepSpaceSurface.copy(alpha = 0.86f)),
          ),
        )
        .border(1.dp, borderColor, shape)
        .padding(6.dp)
        .testTag("tab_card_${state.tabLabel}"),
  ) {
    // Header: T1 + Status Pill + MAC suffix
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Box(
          modifier =
            Modifier
              .size(7.dp)
              .clip(CircleShape)
              .background(statusColor),
        )
        Text(
          text = state.tabLabel,
          style = MaterialTheme.typography.titleSmall,
          color = TextPrimary,
          fontWeight = FontWeight.Bold,
        )
        Text(
          text = state.fingerprint.macAddress.takeLast(5),
          style = MaterialTheme.typography.labelSmall,
          color = TextMuted,
          maxLines = 1,
        )
      }

      Surface(
        shape = RoundedCornerShape(6.dp),
        color = statusColor.copy(alpha = 0.16f),
        border = BorderStroke(0.5.dp, statusColor.copy(alpha = 0.45f)),
      ) {
        Text(
          text = state.status.label,
          style = MaterialTheme.typography.labelSmall,
          color = statusColor,
          modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
        )
      }
    }

    Text(
      text = state.currentEmail.ifBlank { state.currentStep },
      style = MaterialTheme.typography.labelSmall,
      color = if (state.currentEmail.isNotBlank()) TextPrimary else TextSecondary,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )

    Spacer(modifier = Modifier.height(4.dp))

    // Fluid WebView Viewport filling remaining card height
    Box(
      modifier =
        Modifier
          .weight(1f)
          .fillMaxWidth()
          .clip(RoundedCornerShape(8.dp))
          .background(DeepSpaceBg)
          .border(0.5.dp, GlassBorder, RoundedCornerShape(8.dp)),
      contentAlignment = Alignment.Center,
    ) {
      if (attachWebView) {
        ManagedWebViewHost(bridge = bridge, modifier = Modifier.fillMaxSize())
      } else {
        Text(
          text = "Zoomed",
          style = MaterialTheme.typography.labelSmall,
          color = NeonCyan,
        )
      }
    }

    Spacer(modifier = Modifier.height(4.dp))

    // Action Bar: Run, Wipe, Zoom (48dp minimum interactive targets)
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      TabMiniAction(
        label = "Run",
        icon = Icons.Filled.PlayArrow,
        tint = NeonEmerald,
        testTag = "tab_${state.tabLabel}_run",
        onClick = onRun,
        modifier = Modifier.weight(1f),
      )
      TabMiniAction(
        label = "Wipe",
        icon = Icons.Filled.CleaningServices,
        tint = NeonAmber,
        testTag = "tab_${state.tabLabel}_wipe",
        onClick = onWipe,
        modifier = Modifier.weight(1f),
      )
      TabMiniAction(
        label = "Zoom",
        icon = Icons.Filled.OpenInFull,
        tint = NeonCyan,
        testTag = "tab_${state.tabLabel}_zoom",
        onClick = onZoom,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
private fun TabMiniAction(
  label: String,
  icon: ImageVector,
  tint: Color,
  testTag: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    shape = RoundedCornerShape(8.dp),
    color = tint.copy(alpha = 0.12f),
    border = BorderStroke(0.5.dp, tint.copy(alpha = 0.35f)),
    modifier =
      modifier
        .minimumInteractiveComponentSize()
        .testTag(testTag)
        .clickable(onClick = onClick),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 3.dp, vertical = 6.dp),
      horizontalArrangement = Arrangement.Center,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = icon,
        contentDescription = label,
        tint = tint,
        modifier = Modifier.size(13.dp),
      )
      Spacer(modifier = Modifier.width(2.dp))
      Text(
        text = label,
        style = MaterialTheme.typography.labelSmall,
        color = tint,
        fontWeight = FontWeight.SemiBold,
        maxLines = 1,
      )
    }
  }
}

@Composable
fun ZoomedWebViewOverlay(
  state: TabState,
  bridge: WebViewAutomationBridge,
  onWipe: () -> Unit,
  onCloseZoom: () -> Unit,
) {
  BackHandler(onBack = onCloseZoom)

  Box(
    modifier =
      Modifier
        .fillMaxSize()
        .background(DeepSpaceBg.copy(alpha = 0.96f))
        .padding(10.dp),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxSize()
          .clip(RoundedCornerShape(16.dp))
          .background(DeepSpaceSurface)
          .border(1.dp, GlassBorderActive, RoundedCornerShape(16.dp))
          .padding(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = "${state.tabLabel} • ${state.status.label} (${state.detectedScreen})",
            style = MaterialTheme.typography.titleSmall,
            color = NeonCyan,
          )
          Text(
            text = "${state.currentEmail.ifBlank { "Idle" }} • MAC ${state.fingerprint.macAddress}",
            style = MaterialTheme.typography.labelSmall,
            color = TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = NeonAmber.copy(alpha = 0.15f),
            border = BorderStroke(1.dp, NeonAmber.copy(alpha = 0.45f)),
            modifier =
              Modifier
                .minimumInteractiveComponentSize()
                .clickable(onClick = onWipe),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Icon(Icons.Filled.CleaningServices, contentDescription = "Wipe", tint = NeonAmber, modifier = Modifier.size(16.dp))
              Spacer(modifier = Modifier.width(4.dp))
              Text("Wipe", style = MaterialTheme.typography.labelMedium, color = NeonAmber)
            }
          }

          Surface(
            shape = RoundedCornerShape(10.dp),
            color = NeonViolet.copy(alpha = 0.20f),
            border = BorderStroke(1.dp, NeonViolet.copy(alpha = 0.55f)),
            modifier =
              Modifier
                .minimumInteractiveComponentSize()
                .testTag("close_zoom_button")
                .clickable(onClick = onCloseZoom),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Icon(Icons.Filled.CloseFullscreen, contentDescription = "Exit Zoom", tint = TextPrimary, modifier = Modifier.size(16.dp))
              Spacer(modifier = Modifier.width(4.dp))
              Text("Grid", style = MaterialTheme.typography.labelMedium, color = TextPrimary)
            }
          }
        }
      }

      Spacer(modifier = Modifier.height(8.dp))

      Box(
        modifier =
          Modifier
            .weight(1f)
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .border(1.dp, GlassBorder, RoundedCornerShape(12.dp)),
      ) {
        ManagedWebViewHost(bridge = bridge, modifier = Modifier.fillMaxSize())
      }
    }
  }
}

@Composable
fun ManagedWebViewHost(
  bridge: WebViewAutomationBridge,
  modifier: Modifier = Modifier,
) {
  AndroidView(
    factory = {
      val wv: WebView = bridge.getOrCreateWebView()
      (wv.parent as? ViewGroup)?.removeView(wv)
      wv
    },
    modifier = modifier,
  )
}
