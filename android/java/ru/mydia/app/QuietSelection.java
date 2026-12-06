package ru.mydia.app;

import android.graphics.Rect;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;

/** Выделение и его ручки работают как обычно, но всплывающее меню Android остаётся пустым и не показывается. */
final class QuietSelection extends ActionMode.Callback2 {
    private final ActionMode.Callback inner;
    QuietSelection(ActionMode.Callback inner) { this.inner = inner; }

    @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
        boolean made = inner.onCreateActionMode(mode, menu);
        menu.clear();
        return made;
    }

    @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
        inner.onPrepareActionMode(mode, menu);
        menu.clear();
        return true;
    }

    @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) { return inner.onActionItemClicked(mode, item); }

    @Override public void onDestroyActionMode(ActionMode mode) { inner.onDestroyActionMode(mode); }

    @Override public void onGetContentRect(ActionMode mode, View view, Rect out) {
        if (inner instanceof ActionMode.Callback2) ((ActionMode.Callback2) inner).onGetContentRect(mode, view, out);
        else super.onGetContentRect(mode, view, out);
    }
}
