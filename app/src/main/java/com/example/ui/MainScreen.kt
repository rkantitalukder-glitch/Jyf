package com.example.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.model.LogEntry
import com.example.model.LogLevel
import com.example.ui.theme.DeepSpaceBg
import com.example.ui.theme.DeepSpaceSurface
import com.example.ui.theme.GlassBorder
import com.example.ui.theme.GlassBorderActive
import com.example.ui.theme.NeonAmber
import com.example.ui.theme.NeonCrimson
import com.example.ui.theme.NeonCyan
import com.example.ui.theme.NeonEmerald
import com.example.ui.theme.NeonViolet
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary

@Composable
fun MainScreen(viewModel: MainViewModel) {
  val settings by viewModel.settings.collectAsStateWithLifecycle()
  val vaultRecords by viewModel.vaultRecords.collectAsStateWithLifecycle()
  val completedCount by viewModel.completedCount.collectAsStateWithLifecycle()
  val tabStates by viewModel.tabStates.collectAsStateWithLifecycle()
  val isRunning by viewModel.isRunning.collectAsStateWithLifecycle()
  val logs by viewModel.logs.collectAsStateWithLifecycle()
  val toastMessage by viewModel.toastMessage.collectAsStateWithLifecycle()
  val showDeleteConfirm by viewModel.showDeleteConfirm.collectAsStateWithLifecycle()

  var showLogsSheet by remember { mutableStateOf(false) }
  val snackbarHostState = remember { SnackbarHostState() }

  LaunchedEffect(toastMessage) {
    val msg = toastMessage ?: return@LaunchedEffect
    snackbarHostState.showSnackbar(msg)
    viewModel.clearToast()
  }

  val zoomedTab = tabStates.firstOrNull { it.isZoomed }

  Box(
    modifier =
      Modifier
        .fillMaxSize()
        .background(DeepSpaceBg)
        .drawBehind {
          drawCircle(
            brush =
              Brush.radialGradient(
                colors = listOf(NeonCyan.copy(alpha = 0.14f), Color.Transparent),
                center = Offset(size.width * 0.15f, size.height * 0.08f),
                radius = size.maxDimension * 0.55f,
              ),
          )
          drawCircle(
            brush =
              Brush.radialGradient(
                colors = listOf(NeonViolet.copy(alpha = 0.16f), Color.Transparent),
                center = Offset(size.width * 0.88f, size.height * 0.45f),
                radius = size.maxDimension * 0.6f,
              ),
          )
        },
  ) {
    Scaffold(
      containerColor = Color.Transparent,
      contentWindowInsets = WindowInsets.safeDrawing,
      snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
    ) { innerPadding ->
      BoxWithConstraints(
        modifier =
          Modifier
            .fillMaxSize()
            .padding(innerPadding)
            .padding(horizontal = 8.dp, vertical = 6.dp),
      ) {
        val isWide = maxWidth >= 840.dp

        if (isWide) {
          Row(
            modifier = Modifier.fillMaxSize(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Column(
              modifier = Modifier.width(340.dp).fillMaxHeight(),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              UnifiedHeaderAndVaultBar(
                isRunning = isRunning,
                savedCount = vaultRecords.size,
                completedCount = completedCount,
                logCount = logs.size,
                onDownloadXlsx = viewModel::downloadXlsx,
                onDeleteVault = viewModel::requestDeleteVault,
                onOpenLogs = { showLogsSheet = true },
              )
              TopControlPanel(
                password = settings.accountPassword,
                country = settings.country,
                bulkEmailsRaw = settings.bulkEmailsRaw,
                loadedEmailCount = viewModel.countLoadedEmails(settings.bulkEmailsRaw),
                isRunning = isRunning,
                onPasswordChange = viewModel::updatePassword,
                onCountryChange = viewModel::updateCountry,
                onBulkEmailsChange = viewModel::updateBulkEmails,
                onStart = viewModel::startAll,
                onStop = viewModel::stopAll,
              )
              LiveLogsPanel(logs = logs, modifier = Modifier.weight(1f))
            }

            WebViewQuadGrid(
              tabStates = tabStates,
              bridgeProvider = viewModel::getBridge,
              onRunTab = viewModel::runTab,
              onWipeTab = viewModel::wipeTab,
              onZoomTab = viewModel::toggleZoom,
              modifier = Modifier.weight(1f).fillMaxHeight(),
            )
          }
        } else {
          Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            UnifiedHeaderAndVaultBar(
              isRunning = isRunning,
              savedCount = vaultRecords.size,
              completedCount = completedCount,
              logCount = logs.size,
              onDownloadXlsx = viewModel::downloadXlsx,
              onDeleteVault = viewModel::requestDeleteVault,
              onOpenLogs = { showLogsSheet = true },
            )

            TopControlPanel(
              password = settings.accountPassword,
              country = settings.country,
              bulkEmailsRaw = settings.bulkEmailsRaw,
              loadedEmailCount = viewModel.countLoadedEmails(settings.bulkEmailsRaw),
              isRunning = isRunning,
              onPasswordChange = viewModel::updatePassword,
              onCountryChange = viewModel::updateCountry,
              onBulkEmailsChange = viewModel::updateBulkEmails,
              onStart = viewModel::startAll,
              onStop = viewModel::stopAll,
            )

            WebViewQuadGrid(
              tabStates = tabStates,
              bridgeProvider = viewModel::getBridge,
              onRunTab = viewModel::runTab,
              onWipeTab = viewModel::wipeTab,
              onZoomTab = viewModel::toggleZoom,
              modifier = Modifier.weight(1f).fillMaxWidth(),
            )
          }
        }
      }
    }

    if (showLogsSheet) {
      LogsOverlayModal(
        logs = logs,
        onClose = { showLogsSheet = false },
      )
    }

    if (zoomedTab != null) {
      Box(
        modifier =
          Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing),
      ) {
        ZoomedWebViewOverlay(
          state = zoomedTab,
          bridge = viewModel.getBridge(zoomedTab.tabIndex),
          onWipe = { viewModel.wipeTab(zoomedTab.tabIndex) },
          onCloseZoom = viewModel::closeZoom,
        )
      }
    }

    if (showDeleteConfirm) {
      DeleteVaultConfirmDialog(
        onConfirm = viewModel::confirmDeleteVault,
        onDismiss = viewModel::dismissDeleteVault,
      )
    }
  }
}

@Composable
private fun LogsOverlayModal(
  logs: List<LogEntry>,
  onClose: () -> Unit,
) {
  BackHandler(onBack = onClose)

  Box(
    modifier =
      Modifier
        .fillMaxSize()
        .background(DeepSpaceBg.copy(alpha = 0.92f))
        .windowInsetsPadding(WindowInsets.safeDrawing)
        .padding(12.dp),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxSize()
          .clip(RoundedCornerShape(18.dp))
          .background(DeepSpaceSurface)
          .border(1.dp, GlassBorderActive, RoundedCornerShape(18.dp))
          .padding(12.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Terminal,
            contentDescription = null,
            tint = NeonCyan,
            modifier = Modifier.size(18.dp),
          )
          Text(
            text = "Live Telemetry Logs",
            style = MaterialTheme.typography.titleMedium,
            color = TextPrimary,
          )
        }

        IconButton(
          onClick = onClose,
          modifier = Modifier.testTag("close_logs_button"),
        ) {
          Icon(
            imageVector = Icons.Filled.Close,
            contentDescription = "Close logs",
            tint = TextPrimary,
            modifier = Modifier.size(20.dp),
          )
        }
      }

      Spacer(modifier = Modifier.height(8.dp))
      LiveLogsPanel(logs = logs, modifier = Modifier.weight(1f))
    }
  }
}

@Composable
private fun LiveLogsPanel(
  logs: List<LogEntry>,
  modifier: Modifier = Modifier,
) {
  val listState = rememberLazyListState()
  LaunchedEffect(logs.size) {
    if (logs.isNotEmpty()) {
      listState.animateScrollToItem(logs.lastIndex)
    }
  }

  Box(
    modifier =
      modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(12.dp))
        .background(Color.Black.copy(alpha = 0.5f))
        .border(1.dp, GlassBorder, RoundedCornerShape(12.dp))
        .padding(10.dp),
  ) {
    if (logs.isEmpty()) {
      Text(
        text = "Waiting for automation events...",
        style = MaterialTheme.typography.labelSmall,
        color = TextMuted,
      )
    } else {
      LazyColumn(
        state = listState,
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        items(logs, key = { it.id }) { item ->
          val msgColor =
            when (item.level) {
              LogLevel.INFO -> TextPrimary
              LogLevel.SUCCESS -> NeonEmerald
              LogLevel.WARN -> NeonAmber
              LogLevel.ERROR -> NeonCrimson
            }
          Text(
            text = "[${item.time}][${item.tabTag}] ${item.message}",
            style = MaterialTheme.typography.labelSmall,
            color = msgColor,
          )
        }
      }
    }
  }
}
