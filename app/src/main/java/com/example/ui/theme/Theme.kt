package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val DarkSpaceColorScheme =
  darkColorScheme(
    primary = NeonCyan,
    onPrimary = Color(0xFF041318),
    secondary = NeonViolet,
    onSecondary = Color.White,
    tertiary = NeonEmerald,
    onTertiary = Color(0xFF021A12),
    background = DeepSpaceBg,
    onBackground = TextPrimary,
    surface = DeepSpaceSurface,
    onSurface = TextPrimary,
    surfaceVariant = Color(0xFF1A2233),
    onSurfaceVariant = TextSecondary,
    outline = GlassBorder,
    error = NeonCrimson,
    onError = Color.White,
  )

@Composable
fun MyApplicationTheme(
  content: @Composable () -> Unit,
) {
  MaterialTheme(
    colorScheme = DarkSpaceColorScheme,
    typography = Typography,
    content = content,
  )
}
